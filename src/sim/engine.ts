import EventEmitter from 'eventemitter3';
import { loadState, saveState } from '../storage';
import { FACILITIES, ROADS } from '../data/townData';
import { getScenarioById, SCENARIOS } from '../data/scenarios';
import type {
  AlertLevel,
  ChoiceRecord,
  EvalAxisKey,
  EvaluationResult,
  EventFeedbackState,
  FacilityId,
  FacilityState,
  GameEventDef,
  PhaseNumber,
  ResidentGroup,
  RoadId,
  RoadState,
  SaveProgress,
  ScenarioDef,
  ScreenMode,
  StatusTabId,
  Stockpile,
  TargetSelection,
  WeatherState,
} from '../types';

const SAVE_KEY = 'bosai_center_progress_v1';

const DEFAULT_SAVE: SaveProgress = {
  schemaVersion: 1,
  bestRanks: {},
  bestScores: {},
  completedMissions: [],
};

export class SimulationEngine extends EventEmitter {
  screen: ScreenMode = 'title';
  selectedScenarioId: string = SCENARIOS[0].id;
  scenario: ScenarioDef = SCENARIOS[0];

  phase: PhaseNumber = 1;
  phaseElapsed = 0;
  alertLevel: AlertLevel = 1;
  weather: WeatherState = 'sunny';
  riverLevel = 20;
  quakeMagnitude = 'なし';

  hazardMapRevealed = false;
  hazardOverlayOpen = false;
  facilities: Record<FacilityId, FacilityState> = {} as Record<FacilityId, FacilityState>;
  roads: Record<RoadId, RoadState> = {} as Record<RoadId, RoadState>;
  residents: ResidentGroup[] = [];
  stockpile: Stockpile = {
    water: 6,
    food: 6,
    firstAid: 4,
    blankets: 4,
    portableToilet: 4,
    flashlight: 4,
    generator: 2,
    staff: 5,
  };

  // Event-driven progression state
  activeEvents: GameEventDef[] = [];
  eventIndex = 0;
  pendingFeedback: EventFeedbackState | null = null;
  choiceHistory: ChoiceRecord[] = [];
  prepFlags: Set<string> = new Set();

  // Lightweight map inspect note & optional status sheet
  mapNote: string | null = null;
  mapNoteTimer = 0;
  statusModalTab: StatusTabId | null = null;
  paused = false;

  lastEvaluation: EvaluationResult | null = null;
  saveProgress: SaveProgress = structuredClone(DEFAULT_SAVE);

  constructor() {
    super();
    this.initTownDefaults();
    void this.hydrateSave();
  }

  private async hydrateSave(): Promise<void> {
    try {
      const raw = await loadState<SaveProgress | null>(SAVE_KEY, null);
      if (raw && typeof raw === 'object') {
        this.saveProgress = {
          schemaVersion: 1,
          bestRanks: raw.bestRanks && typeof raw.bestRanks === 'object' ? { ...raw.bestRanks } : {},
          bestScores: raw.bestScores && typeof raw.bestScores === 'object' ? { ...raw.bestScores } : {},
          completedMissions: Array.isArray(raw.completedMissions) ? [...raw.completedMissions] : [],
        };
        this.emit('state_changed');
      }
    } catch {
      // Fallback to default save cleanly
    }
  }

  private initTownDefaults(): void {
    const facs = {} as Record<FacilityId, FacilityState>;
    for (const f of FACILITIES) {
      facs[f.id] = {
        id: f.id,
        preparedFlags: {},
        shelterOpen: false,
        damaged: false,
        fireActive: false,
        fireExtinguished: false,
        powerOutage: false,
        slopeWarning: false,
        windDebris: false,
        heavySnowRoof: false,
        inspectedAfter: false,
        utilitiesRestored: false,
        suppliesDelivered: false,
        statusNote: '異常なし',
      };
    }
    this.facilities = facs;

    const rds = {} as Record<RoadId, RoadState>;
    for (const r of ROADS) {
      rds[r.id] = {
        id: r.id,
        flooded: false,
        cracked: false,
        debrisBlocked: false,
        icy: false,
        snowBlocked: false,
        blocked: false,
        repaired: false,
        checkedRoute: false,
      };
    }
    this.roads = rds;
  }

  selectScenario(scenarioId: string): void {
    this.selectedScenarioId = scenarioId;
    this.scenario = getScenarioById(scenarioId);
    this.emit('state_changed');
  }

  private buildRunEvents(sc: ScenarioDef): GameEventDef[] {
    const p1 = sc.events.filter((e) => e.phase === 1);
    const p2Core = sc.events.filter((e) => e.phase === 2);
    const p3 = sc.events.filter((e) => e.phase === 3);

    const pool = sc.suddenEventPool ? [...sc.suddenEventPool] : [];
    // Fisher-Yates shuffle to pick up to 2 varied sudden emergency events per run
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const pickedSudden = pool.slice(0, Math.min(2, pool.length));

    const p2Merged: GameEventDef[] = [];
    for (let i = 0; i < p2Core.length; i++) {
      p2Merged.push(p2Core[i]);
      if (i === 0 && pickedSudden[0]) {
        p2Merged.push(pickedSudden[0]);
      } else if (i === Math.min(2, p2Core.length - 1) && pickedSudden[1]) {
        p2Merged.push(pickedSudden[1]);
      }
    }
    // If core had only 1 event and 2 sudden events were picked, ensure 2nd is included
    if (pickedSudden[1] && !p2Merged.includes(pickedSudden[1])) {
      p2Merged.push(pickedSudden[1]);
    }

    return [...p1, ...p2Merged, ...p3];
  }

  getPhaseEvents(phase: PhaseNumber = this.phase): GameEventDef[] {
    const source = this.activeEvents.length > 0 ? this.activeEvents : this.scenario.events;
    return source.filter((e) => e.phase === phase);
  }

  getCurrentEvent(): GameEventDef | null {
    if (this.screen !== 'playing') return null;
    const list = this.getPhaseEvents(this.phase);
    return list[this.eventIndex] ?? null;
  }

  getActiveFocusTarget(): TargetSelection {
    if (this.screen !== 'playing') return null;
    if (this.pendingFeedback) return this.pendingFeedback.event.focusTarget;
    return this.getCurrentEvent()?.focusTarget ?? null;
  }

  startMission(scenarioId?: string): void {
    if (scenarioId) {
      this.selectScenario(scenarioId);
    }
    const sc = this.scenario;
    this.initTownDefaults();

    this.screen = 'playing';
    this.phase = 1;
    this.phaseElapsed = 0;
    this.alertLevel = sc.initialAlertLevel;
    this.weather = sc.initialWeather;
    this.riverLevel = sc.initialRiverLevel;
    this.quakeMagnitude = 'なし';
    this.hazardMapRevealed = false;
    this.hazardOverlayOpen = false;
    this.stockpile = { ...sc.initialStockpile };

    this.activeEvents = this.buildRunEvents(sc);
    this.eventIndex = 0;
    this.pendingFeedback = null;
    this.choiceHistory = [];
    this.prepFlags.clear();
    this.mapNote = null;
    this.mapNoteTimer = 0;
    this.statusModalTab = null;
    this.lastEvaluation = null;
    this.paused = false;

    this.residents = sc.residents.map((r) => ({
      ...r,
      status: 'home',
      evacuationOrdered: false,
      assistanceDispatched: false,
      healthChecked: false,
      moveProgress: 0,
    }));

    this.activateCurrentEvent();

    this.emit('mission_started', sc.id);
    this.emit('screen_changed', this.screen);
    this.emit('state_changed');
  }

  returnToTitle(): void {
    this.screen = 'title';
    this.activeEvents = [];
    this.pendingFeedback = null;
    this.statusModalTab = null;
    this.mapNote = null;
    this.weather = 'sunny';
    this.riverLevel = 20;
    this.hazardMapRevealed = false;
    this.hazardOverlayOpen = false;
    this.initTownDefaults();
    this.emit('screen_changed', this.screen);
    this.emit('state_changed');
  }

  openStatusModal(tab: StatusTabId | null): void {
    this.statusModalTab = this.statusModalTab === tab ? null : tab;
    this.emit('state_changed');
  }

  toggleHazardMap(force?: boolean): void {
    if (this.screen !== 'playing') return;
    this.hazardOverlayOpen = force !== undefined ? force : !this.hazardOverlayOpen;
    this.emit('state_changed');
  }

  inspectMapTarget(target: TargetSelection): void {
    if (!target || this.screen !== 'playing') return;
    const focus = this.getActiveFocusTarget();
    if (focus && focus.kind === target.kind && focus.id === target.id) {
      this.emit('pulse_event_card');
    }

    if (target.kind === 'facility') {
      const def = FACILITIES.find((f) => f.id === target.id);
      const st = this.facilities[target.id];
      if (def && st) {
        const statusText = st.fireActive
          ? '🔥 火災発生中！'
          : st.powerOutage
            ? '⚡ 停電発生中！'
            : st.heavySnowRoof
              ? '❄️ 屋根の雪・落雪に注意！'
              : st.slopeWarning
                ? '⛰️ 斜面に異変！土砂警戒'
                : st.windDebris
                  ? '🌪️ 飛散物・強風被害あり'
                  : st.shelterOpen
                    ? '🟢 避難所 開設中'
                    : st.statusNote;
        this.mapNote = `🏢 ${def.name}：${statusText}`;
        this.mapNoteTimer = 3.5;
      }
    } else {
      const def = ROADS.find((r) => r.id === target.id);
      const st = this.roads[target.id];
      if (def && st) {
        const status = st.blocked
          ? '⛔ 通行止め（安全確保）'
          : st.flooded
            ? '🌊 冠水！通行危険'
            : st.snowBlocked
              ? '❄️ 大雪・立ち往生で通行危険'
              : st.icy
                ? '🧊 路面凍結！スリップ危険'
                : st.debrisBlocked
                  ? '🪵 倒木・土砂で通行危険'
                  : st.cracked
                    ? '⚠️ ひび割れ・落下物'
                    : st.repaired
                      ? '✓ 安全確認・復旧済み'
                      : st.checkedRoute
                        ? '✓ 安全な高台ルート'
                        : '通行可能';
        this.mapNote = `🛣️ ${def.name}：${status}`;
        this.mapNoteTimer = 3.5;
      }
    }
    this.emit('target_selected', target);
    this.emit('state_changed');
  }

  private activateCurrentEvent(): void {
    const ev = this.getCurrentEvent();
    if (!ev) return;

    if (ev.onStart) {
      if (ev.onStart.alertLevel !== undefined) this.alertLevel = ev.onStart.alertLevel;
      if (ev.onStart.weather !== undefined) this.weather = ev.onStart.weather;
      if (ev.onStart.riverLevel !== undefined) this.riverLevel = ev.onStart.riverLevel;
      if (ev.onStart.quakeMagnitude !== undefined) this.quakeMagnitude = ev.onStart.quakeMagnitude;
      if (ev.onStart.effectKey) {
        this.applyEventStartEffect(ev.onStart.effectKey);
      }
    }

    this.emit('event_started', ev);
  }

  private applyEventStartEffect(effectKey: string): void {
    if (effectKey === 'quake_hit') {
      this.roads.road_station_ave.cracked = true;
      const secured = this.prepFlags.has('furniture_fixed');
      this.facilities.residential_north.damaged = !secured;
      this.facilities.residential_north.statusNote = secured
        ? '家具固定のおかげで室内被害なし！'
        : '家具が倒れて避難しにくい状態！';
      this.emit('quake_shake');
    } else if (effectKey === 'shop_fire') {
      this.facilities.shopping_street.fireActive = true;
      this.facilities.shopping_street.statusNote = '小火（ぼや）発生！消防署の出動が必要！';
    } else if (effectKey === 'river_needs_help') {
      for (const r of this.residents) {
        if (r.homeFacility === 'residential_river' && r.status === 'home') {
          r.status = 'needs_help';
        }
      }
      this.facilities.residential_river.statusNote = '高齢者・車いすの方が避難支援を待っています！';
    } else if (effectKey === 'rain_level3') {
      this.facilities.river.statusNote = '水位上昇中（警戒レベル3）';
      for (const r of this.residents) {
        if (r.homeFacility === 'residential_river' && r.status === 'home') {
          r.status = 'needs_help';
        }
      }
    } else if (effectKey === 'road_flood') {
      this.roads.road_river_bridge.flooded = true;
      this.facilities.river.statusNote = '川の水があふれ始め、道路が冠水！';
    } else if (effectKey === 'flood_level4') {
      this.facilities.station.statusNote = '警戒レベル4！ただちに高台へ避難を！';
    } else if (effectKey === 'ty_storm_hit') {
      const winSafe = this.prepFlags.has('windows_protected');
      this.facilities.residential_north.damaged = !winSafe;
      this.facilities.residential_north.statusNote = winSafe
        ? '窓対策のおかげで室内は安全！不要な外出を控えよう'
        : '強風で窓ガラスが危険な状態！';
      this.facilities.river.statusNote = '台風の大雨で水位上昇中（警戒レベル3）';
      for (const r of this.residents) {
        if (r.homeFacility === 'residential_river' && r.status === 'home') {
          r.status = 'needs_help';
        }
      }
    } else if (effectKey === 'ty_wind_debris_road') {
      this.roads.road_station_ave.debrisBlocked = true;
      const secured = this.prepFlags.has('debris_secured');
      if (!secured) {
        this.facilities.shopping_street.windDebris = true;
        this.facilities.shopping_street.damaged = true;
        this.facilities.shopping_street.statusNote = '看板・鉢植えが飛ばされ道路に散乱！';
      } else {
        this.facilities.shopping_street.statusNote = '事前固定のおかげで商店街の被害は最小限！';
      }
    } else if (effectKey === 'ty_river_flood_lv4') {
      this.roads.road_river_bridge.flooded = true;
      this.facilities.river.statusNote = '警戒レベル4！川がはんらん寸前！';
    } else if (effectKey === 'ls_slope_anomaly') {
      this.facilities.hill.slopeWarning = true;
      this.facilities.hill.statusNote = '斜面に異変！地鳴りとにごった湧き水！';
      for (const r of this.residents) {
        if (r.homeFacility === 'residential_north' && r.needsAssistance && r.status === 'home') {
          r.status = 'needs_help';
        }
      }
    } else if (effectKey === 'ls_road_mudslide') {
      this.roads.road_hill_path.debrisBlocked = true;
      this.facilities.hill.slopeWarning = true;
    } else if (effectKey === 'ls_level4_alert') {
      this.facilities.hill.slopeWarning = true;
      this.facilities.elementary_school.statusNote = '警戒レベル4！斜面から離れた避難所へ！';
    } else if (effectKey === 'sudden_blackout_cmd') {
      this.facilities.command_center.powerOutage = true;
      this.facilities.shelter.powerOutage = true;
      this.facilities.command_center.statusNote = '突発停電発生！非常用発電機が必要！';
    } else if (effectKey === 'sudden_blackout_shelter') {
      this.facilities.shelter.powerOutage = true;
      this.facilities.shelter.statusNote = '避難所まわりが停電中！明かりと防寒が必要！';
    } else if (effectKey === 'sudden_road_hill_block') {
      this.roads.road_hill_path.debrisBlocked = true;
    } else if (effectKey === 'sudden_road_station_flood') {
      this.roads.road_station_ave.flooded = true;
    } else if (effectKey === 'sudden_river_surge') {
      this.facilities.river.statusNote = '上流の豪雨で水位が急上昇！接近禁止！';
    } else if (effectKey === 'sudden_slope_spring') {
      this.facilities.hill.slopeWarning = true;
      this.facilities.hill.statusNote = '斜面からにごった水と小石が流出！';
    } else if (effectKey === 'sudden_shelter_crowd') {
      this.facilities.shelter.statusNote = '避難者が増え、物資が不足しそう！';
    } else if (effectKey === 'sudden_shop_roof') {
      this.facilities.shopping_street.windDebris = true;
      this.facilities.shopping_street.statusNote = '強風で看板・屋根が外れかけている！';
    } else if (effectKey === 'sudden_family_north_help') {
      for (const r of this.residents) {
        if (r.homeFacility === 'residential_north' && r.status === 'home') {
          r.status = 'needs_help';
        }
      }
      this.facilities.residential_north.statusNote = '小さな子どもがいる家庭から緊急の支援要請！';
    } else if (effectKey === 'sudden_elderly_river_help') {
      for (const r of this.residents) {
        if (r.homeFacility === 'residential_river' && r.status === 'home') {
          r.status = 'needs_help';
        }
      }
      this.facilities.residential_river.statusNote = '高齢者・子ども家庭から緊急の支援要請！';
    } else if (effectKey === 'sn_blizzard_hit') {
      this.roads.road_river_bridge.icy = true;
      this.facilities.river.statusNote = '橋の路面がツルツルに凍結！スリップ危険！';
    } else if (effectKey === 'sn_cold_needs_help') {
      for (const r of this.residents) {
        if (r.homeFacility === 'residential_river' && r.status === 'home') {
          r.status = 'needs_help';
        }
      }
      this.facilities.residential_river.statusNote = '大雪と厳しい冷え込みで避難支援が必要！';
    } else if (effectKey === 'sn_station_alert') {
      this.facilities.station.statusNote = '電車・バス運休！帰宅困難者が寒さに困っている！';
      for (const r of this.residents) {
        if (r.homeFacility === 'station' && r.status === 'home') {
          r.status = 'needs_help';
        }
      }
    } else if (effectKey === 'sudden_snow_blackout_north') {
      this.facilities.residential_north.powerOutage = true;
      this.facilities.residential_north.statusNote = '大雪で停電・暖房停止！急いで支援が必要！';
      for (const r of this.residents) {
        if (r.homeFacility === 'residential_north' && r.status === 'home') {
          r.status = 'needs_help';
        }
      }
    } else if (effectKey === 'sudden_snow_strand_road') {
      this.roads.road_station_ave.snowBlocked = true;
      this.roads.road_station_ave.icy = true;
    } else if (effectKey === 'sudden_snow_roof_load') {
      this.facilities.shopping_street.heavySnowRoof = true;
      this.facilities.shopping_street.statusNote = '屋根に重い雪が積もり落雪の危険！';
    }
  }

  chooseOption(choiceId: string): boolean {
    if (this.screen !== 'playing' || this.pendingFeedback) return false;
    const ev = this.getCurrentEvent();
    if (!ev) return false;
    const choice = ev.choices.find((c) => c.id === choiceId);
    if (!choice) return false;

    // Deduct stockpile if defined (never locks player out; clamps at 0)
    if (choice.cost) {
      for (const [k, v] of Object.entries(choice.cost)) {
        const key = k as keyof Stockpile;
        this.stockpile[key] = Math.max(0, (this.stockpile[key] ?? 0) - (v ?? 0));
      }
    }

    if (choice.setsPrepFlag) {
      this.prepFlags.add(choice.setsPrepFlag);
    }

    this.applyChoiceEffect(choice.effectKey);

    this.choiceHistory.push({
      eventId: ev.id,
      phase: ev.phase,
      category: ev.category,
      choiceId: choice.id,
      quality: choice.quality,
      score: choice.score,
      goodNote: choice.goodNote,
      missNote: choice.missNote,
      tipNote: choice.tipNote,
    });

    const phaseEvents = this.getPhaseEvents(this.phase);
    const isLastInPhase = this.eventIndex >= phaseEvents.length - 1;
    const isLastInMission = isLastInPhase && this.phase === 3;

    const prepBonusText =
      choice.prepBonusFlag && this.prepFlags.has(choice.prepBonusFlag)
        ? choice.prepBonusText
        : undefined;

    this.pendingFeedback = {
      event: ev,
      choice,
      resultTitle: choice.resultTitle,
      resultText: choice.resultText,
      prepBonusText,
      isLastInPhase,
      isLastInMission,
    };

    this.emit('choice_made', { event: ev, choice });
    this.emit('state_changed');
    return true;
  }

  continueFromFeedback(): void {
    if (this.screen !== 'playing' || !this.pendingFeedback) return;
    const { isLastInPhase, isLastInMission } = this.pendingFeedback;
    this.pendingFeedback = null;

    if (isLastInMission) {
      this.finishMission();
      return;
    }

    if (isLastInPhase) {
      this.advancePhase();
      return;
    }

    this.eventIndex += 1;
    this.activateCurrentEvent();
    this.emit('state_changed');
  }

  advancePhase(): void {
    if (this.screen !== 'playing') return;
    this.pendingFeedback = null;
    this.statusModalTab = null;

    if (this.phase === 1) {
      this.phase = 2;
      this.eventIndex = 0;
      this.phaseElapsed = 0;
      this.hazardOverlayOpen = false;
      this.emit('phase_changed', 2);
      this.activateCurrentEvent();
      this.emit('state_changed');
      return;
    }

    if (this.phase === 2) {
      this.phase = 3;
      this.eventIndex = 0;
      this.phaseElapsed = 0;
      this.weather = 'aftermath';
      if (this.scenario.disasterType === 'flood') {
        this.riverLevel = 46;
      } else if (this.scenario.disasterType === 'typhoon') {
        this.riverLevel = 44;
      } else if (this.scenario.disasterType === 'landslide') {
        this.riverLevel = 36;
      }
      this.alertLevel = 1;
      for (const r of this.residents) {
        if (r.status === 'evacuating' || r.evacuationOrdered) {
          r.status = 'sheltered';
          r.currentFacility = r.targetShelter;
          r.moveProgress = 1;
        }
      }
      this.emit('phase_changed', 3);
      this.activateCurrentEvent();
      this.emit('state_changed');
      return;
    }

    this.finishMission();
  }

  private applyChoiceEffect(effectKey: string): void {
    switch (effectKey) {
      case 'reveal_hazard_map':
        this.hazardMapRevealed = true;
        this.hazardOverlayOpen = true;
        this.facilities.command_center.preparedFlags.hazard = true;
        this.facilities.command_center.statusNote = 'ハザードマップ確認済み';
        break;

      case 'fl_reveal_hazard_and_river':
        this.hazardMapRevealed = true;
        this.hazardOverlayOpen = true;
        this.facilities.command_center.preparedFlags.hazard = true;
        this.facilities.command_center.statusNote = '洪水ハザードマップ確認済み';
        this.facilities.river.preparedFlags.checked = true;
        this.facilities.river.statusNote = '川の水位・堤防を点検済み';
        break;

      case 'prep_furniture_north':
        this.facilities.residential_north.preparedFlags.furniture = true;
        this.facilities.residential_north.statusNote = '家具固定・安全対策済み';
        break;

      case 'prep_stock_warehouse':
        this.facilities.warehouse.preparedFlags.stocked = true;
        this.facilities.warehouse.statusNote = '備蓄点検・補充済み（物資＋2）';
        this.stockpile.water += 2;
        this.stockpile.food += 2;
        this.stockpile.firstAid += 2;
        this.stockpile.blankets += 2;
        this.stockpile.portableToilet += 2;
        this.stockpile.flashlight += 2;
        break;

      case 'fl_check_route_and_shelter':
        this.roads.road_school_st.checkedRoute = true;
        this.facilities.shelter.preparedFlags.checked = true;
        this.facilities.shelter.statusNote = '高台の避難所・経路を確認済み';
        break;

      case 'eq_open_shelter_and_evac_north':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '避難所 開設中（受け入れ可能）';
        this.orderEvacuationForFacility('residential_north', false);
        break;

      case 'eq_open_shelter_late':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '避難所 開設中（あわてて避難）';
        this.orderEvacuationForFacility('residential_north', false);
        break;

      case 'eq_extinguish_and_evac_shops':
        this.facilities.shopping_street.fireActive = false;
        this.facilities.shopping_street.fireExtinguished = true;
        this.facilities.shopping_street.statusNote = '消防署が消火完了！安全確保';
        this.facilities.fire_station.statusNote = '出動・消火活動完了';
        this.orderEvacuationForFacility('shopping_street', false);
        break;

      case 'eq_fire_delayed':
        this.facilities.shopping_street.fireActive = false;
        this.facilities.shopping_street.damaged = true;
        this.facilities.shopping_street.statusNote = '消火が遅れたが鎮火・避難完了';
        this.orderEvacuationForFacility('shopping_street', false);
        break;

      case 'eq_block_station_road':
      case 'ty_block_station_road':
      case 'sudden_block_station_road':
        this.roads.road_station_ave.blocked = true;
        break;

      case 'eq_assist_river':
      case 'sudden_assist_river_family':
        this.orderEvacuationForFacility('residential_river', true);
        break;

      case 'eq_assist_river_self':
        this.facilities.residential_river.statusNote = '避難支援が遅れている';
        break;

      case 'fl_open_shelter_and_assist_river':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '避難所 開設中（受け入れ可能）';
        this.orderEvacuationForFacility('residential_river', true);
        break;

      case 'fl_open_shelter_only':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '避難所 開設中（川沿いの避難が遅れ）';
        break;

      case 'fl_block_bridge':
        this.roads.road_river_bridge.blocked = true;
        break;

      case 'fl_evac_station_all':
        this.orderEvacuationForFacility('station', false);
        this.orderEvacuationForFacility('residential_north', false);
        break;

      case 'fl_evac_station_late':
        this.orderEvacuationForFacility('station', false);
        break;

      case 'fl_check_hill':
        this.facilities.hill.inspectedAfter = true;
        this.facilities.hill.statusNote = '斜面の監視・注意喚起済み';
        break;

      // ===== Typhoon choice effects =====
      case 'ty_secure_debris':
        this.facilities.shopping_street.preparedFlags.debris = true;
        this.facilities.shopping_street.statusNote = '看板・鉢植えの飛散対策済み';
        break;

      case 'ty_protect_windows':
        this.facilities.residential_north.preparedFlags.windows = true;
        this.facilities.residential_north.statusNote = '雨戸・飛散防止フィルム対策済み';
        break;

      case 'ty_reveal_hazard_and_stock':
        this.hazardMapRevealed = true;
        this.hazardOverlayOpen = true;
        this.facilities.command_center.preparedFlags.hazard = true;
        this.facilities.command_center.statusNote = '台風ハザードマップ確認済み';
        this.facilities.warehouse.preparedFlags.stocked = true;
        this.facilities.warehouse.statusNote = '備蓄点検・補充済み（物資＋2）';
        this.stockpile.water += 2;
        this.stockpile.food += 2;
        this.stockpile.firstAid += 2;
        this.stockpile.blankets += 2;
        this.stockpile.portableToilet += 2;
        this.stockpile.flashlight += 2;
        break;

      case 'ty_shelter_and_assist_river':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '避難所 開設中（受け入れ可能）';
        this.facilities.residential_north.statusNote = '不要な外出を控え、屋内で安全確保';
        this.orderEvacuationForFacility('residential_river', true);
        break;

      case 'ty_shelter_late':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '避難所 開設中（避難開始が遅れ）';
        this.facilities.residential_north.statusNote = '暴風雨の外出による危険あり';
        break;

      case 'ty_evac_all_and_block_bridge':
        this.roads.road_river_bridge.blocked = true;
        this.facilities.shelter.shelterOpen = true;
        this.orderEvacuationForFacility('residential_river', true);
        this.orderEvacuationForFacility('shopping_street', false);
        this.orderEvacuationForFacility('residential_north', false);
        break;

      case 'ty_evac_late':
        this.orderEvacuationForFacility('shopping_street', false);
        break;

      case 'ty_p3_full_recovery':
        this.roads.road_station_ave.debrisBlocked = false;
        this.roads.road_station_ave.blocked = false;
        this.roads.road_station_ave.repaired = true;
        this.roads.road_river_bridge.flooded = false;
        this.roads.road_river_bridge.blocked = false;
        this.roads.road_river_bridge.repaired = true;
        this.facilities.shopping_street.windDebris = false;
        this.facilities.shopping_street.damaged = false;
        this.facilities.shopping_street.statusNote = '飛散物・屋根の安全確認完了！';
        this.facilities.command_center.utilitiesRestored = true;
        this.facilities.command_center.powerOutage = false;
        this.facilities.shelter.powerOutage = false;
        this.facilities.command_center.statusNote = '安全確認・生活再開支援済み';
        for (const r of this.residents) {
          if (r.status === 'sheltered') r.status = 'safe_after';
        }
        break;

      // ===== Landslide choice effects =====
      case 'ls_reveal_hazard_map':
        this.hazardMapRevealed = true;
        this.hazardOverlayOpen = true;
        this.facilities.command_center.preparedFlags.hazard = true;
        this.facilities.command_center.statusNote = '土砂災害警戒区域を確認済み';
        break;

      case 'ls_check_slope_and_route':
        this.facilities.hill.preparedFlags.checked = true;
        this.facilities.hill.statusNote = '斜面・谷の点検済み';
        this.roads.road_school_st.checkedRoute = true;
        this.facilities.shelter.preparedFlags.checked = true;
        this.facilities.shelter.statusNote = '斜面から離れた安全な避難所を確認済み';
        break;

      case 'ls_open_shelter_and_assist_north':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '避難所 開設中（斜面から離れて安全）';
        this.orderEvacuationForFacility('residential_north', true);
        break;

      case 'ls_open_shelter_only':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '避難所 開設中（山ぎわの避難が遅れ）';
        break;

      case 'ls_block_hill_road':
      case 'sudden_block_hill_road':
        this.roads.road_hill_path.blocked = true;
        break;

      case 'ls_evac_away_from_slope':
        this.facilities.shelter.shelterOpen = true;
        this.orderEvacuationForFacility('residential_north', true);
        this.orderEvacuationForFacility('elementary_school', false);
        this.orderEvacuationForFacility('shopping_street', false);
        break;

      case 'ls_evac_late':
        this.orderEvacuationForFacility('elementary_school', false);
        break;

      case 'ls_p3_full_recovery':
        this.roads.road_hill_path.debrisBlocked = false;
        this.roads.road_hill_path.blocked = false;
        this.roads.road_hill_path.repaired = true;
        this.facilities.hill.slopeWarning = false;
        this.facilities.hill.inspectedAfter = true;
        this.facilities.hill.statusNote = '専門家の斜面点検・安全確認完了！';
        this.facilities.command_center.utilitiesRestored = true;
        this.facilities.command_center.powerOutage = false;
        this.facilities.shelter.powerOutage = false;
        this.facilities.command_center.statusNote = '二次災害の安全確認・帰宅案内済み';
        for (const r of this.residents) {
          if (r.status === 'sheltered') r.status = 'safe_after';
        }
        break;

      // ===== Sudden emergency resolution effects =====
      case 'sudden_restore_power':
        this.facilities.command_center.powerOutage = false;
        this.facilities.shelter.powerOutage = false;
        this.facilities.command_center.statusNote = '非常用発電機で電源・通信を確保！';
        if (this.facilities.shelter.shelterOpen) {
          this.facilities.shelter.statusNote = '発電機で明かり復旧・安全に運営中！';
        }
        break;

      case 'sudden_resupply_shelter':
        this.facilities.shelter.suppliesDelivered = true;
        this.facilities.shelter.statusNote = '防災倉庫から追加物資を補充済み！';
        break;

      case 'sudden_assist_north_family':
        this.orderEvacuationForFacility('residential_north', true);
        break;

      case 'sudden_warn_river_surge':
        this.facilities.river.statusNote = '緊急放送で堤防への接近禁止を徹底！';
        break;

      case 'sudden_warn_slope_spring':
        this.facilities.hill.statusNote = '斜面の異変を緊急警報！山ぎわから退避指示済み！';
        this.orderEvacuationForFacility('residential_north', true);
        break;

      case 'sudden_cordon_shop':
        this.facilities.shopping_street.windDebris = false;
        this.facilities.shopping_street.statusNote = '周辺を立入禁止・屋内待機で安全確保！';
        break;

      case 'p3_supply_and_medical':
        this.facilities.shelter.suppliesDelivered = true;
        this.facilities.shelter.statusNote = '物資配布・健康確認完了！';
        this.facilities.hospital.suppliesDelivered = true;
        this.facilities.hospital.statusNote = '全員の健康チェック完了';
        for (const r of this.residents) r.healthChecked = true;
        break;

      case 'p3_supply_partial':
        this.facilities.shelter.suppliesDelivered = true;
        this.facilities.shelter.statusNote = '一部の物資のみ配布';
        break;

      case 'eq_p3_full_recovery':
        this.roads.road_station_ave.cracked = false;
        this.roads.road_station_ave.blocked = false;
        this.roads.road_station_ave.repaired = true;
        this.roads.road_hill_path.debrisBlocked = false;
        this.roads.road_hill_path.blocked = false;
        this.facilities.command_center.powerOutage = false;
        this.facilities.shelter.powerOutage = false;
        this.facilities.command_center.utilitiesRestored = true;
        this.facilities.command_center.statusNote = '安全確認・生活再開支援済み';
        for (const r of this.residents) {
          if (r.status === 'sheltered') r.status = 'safe_after';
        }
        break;

      case 'fl_p3_full_recovery':
        this.roads.road_river_bridge.flooded = false;
        this.roads.road_river_bridge.blocked = false;
        this.roads.road_river_bridge.repaired = true;
        this.roads.road_station_ave.flooded = false;
        this.roads.road_station_ave.blocked = false;
        this.facilities.command_center.powerOutage = false;
        this.facilities.shelter.powerOutage = false;
        this.facilities.command_center.utilitiesRestored = true;
        this.facilities.command_center.statusNote = '安全確認・生活再開支援済み';
        for (const r of this.residents) {
          if (r.status === 'sheltered') r.status = 'safe_after';
        }
        break;

      // ===== Heavy Snow choice effects =====
      case 'sn_prep_supplies':
        this.facilities.warehouse.preparedFlags.stocked = true;
        this.facilities.warehouse.statusNote = '食料・燃料・防寒グッズ補充済み（物資＋2）';
        this.stockpile.water += 2;
        this.stockpile.food += 2;
        this.stockpile.blankets += 3;
        this.stockpile.flashlight += 2;
        this.stockpile.generator += 1;
        break;

      case 'sn_prep_map_gear':
        this.hazardMapRevealed = true;
        this.hazardOverlayOpen = true;
        this.facilities.command_center.preparedFlags.hazard = true;
        this.facilities.command_center.statusNote = '積雪・凍結マップ＆除雪道具を確認済み';
        this.roads.road_school_st.checkedRoute = true;
        break;

      case 'sn_prep_roof_check':
        this.facilities.residential_north.preparedFlags.roof = true;
        this.facilities.residential_north.statusNote = '屋根・木・水道管の凍結対策済み';
        this.facilities.shopping_street.preparedFlags.roof = true;
        break;

      case 'sn_block_icy_bridge':
        this.roads.road_river_bridge.blocked = true;
        this.facilities.river.statusNote = '凍結した橋を通行止め・外出自粛を呼びかけ済み';
        break;

      case 'sn_open_warm_shelter_and_assist':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '暖房つき避難所 開設中（あたたかく受け入れ中）';
        this.orderEvacuationForFacility('residential_river', true);
        break;

      case 'sn_open_shelter_only':
        this.facilities.shelter.shelterOpen = true;
        this.facilities.shelter.statusNote = '避難所 開設中（川沿いの支援が遅れ）';
        break;

      case 'sn_evac_station_and_north':
        this.facilities.shelter.shelterOpen = true;
        this.orderEvacuationForFacility('station', false);
        this.orderEvacuationForFacility('residential_north', false);
        break;

      case 'sn_evac_station_late':
        this.orderEvacuationForFacility('station', false);
        break;

      case 'sudden_snow_restore_heat':
        this.facilities.residential_north.powerOutage = false;
        this.facilities.residential_north.statusNote = '発電機・防寒支援＆避難案内完了！';
        this.facilities.shelter.shelterOpen = true;
        this.orderEvacuationForFacility('residential_north', true);
        break;

      case 'sudden_snow_rescue_road':
        this.roads.road_station_ave.blocked = true;
        this.facilities.shelter.shelterOpen = true;
        this.facilities.station.statusNote = '立ち往生した乗客を避難所へ安全に誘導！';
        this.orderEvacuationForFacility('station', true);
        break;

      case 'sudden_snow_cordon_roof':
        this.facilities.shopping_street.heavySnowRoof = false;
        this.facilities.shopping_street.statusNote = '屋根の下を立入禁止にして落雪事故を防止！';
        break;

      case 'sn_p3_full_recovery':
        this.roads.road_station_ave.snowBlocked = false;
        this.roads.road_station_ave.icy = false;
        this.roads.road_station_ave.blocked = false;
        this.roads.road_station_ave.repaired = true;
        this.roads.road_river_bridge.icy = false;
        this.roads.road_river_bridge.blocked = false;
        this.roads.road_river_bridge.repaired = true;
        this.facilities.shopping_street.heavySnowRoof = false;
        this.facilities.residential_north.powerOutage = false;
        this.facilities.shelter.powerOutage = false;
        this.facilities.command_center.utilitiesRestored = true;
        this.facilities.command_center.statusNote = '主要道路・病院前を優先除雪＆安全確認完了！';
        for (const r of this.residents) {
          if (r.status === 'sheltered') r.status = 'safe_after';
        }
        break;

      case 'p3_recovery_partial':
        this.facilities.command_center.statusNote = '点検が不十分なまま帰宅案内';
        break;

      case 'noop':
      default:
        break;
    }
  }

  private orderEvacuationForFacility(facilityId: FacilityId, withSupport: boolean): void {
    const shelterOpen = this.facilities.shelter.shelterOpen;
    for (const r of this.residents) {
      if (r.homeFacility === facilityId) {
        r.evacuationOrdered = true;
        if (withSupport) r.assistanceDispatched = true;
        if (r.status === 'home' || r.status === 'needs_help') {
          r.status = 'evacuating';
          if (shelterOpen) {
            r.moveProgress = Math.max(r.moveProgress, 0.18);
          }
        }
      }
    }
    this.facilities[facilityId].statusNote = withSupport
      ? '避難支援中（避難所へ移動）'
      : '避難中（安全な場所へ移動）';
  }

  private finishMission(): void {
    this.lastEvaluation = this.computeEvaluation();
    this.screen = 'gameover';
    this.pendingFeedback = null;
    this.statusModalTab = null;

    const id = this.scenario.id;
    const prevScore = this.saveProgress.bestScores[id] ?? -1;
    if (this.lastEvaluation.totalScore > prevScore) {
      this.saveProgress.bestScores[id] = this.lastEvaluation.totalScore;
      this.saveProgress.bestRanks[id] = this.lastEvaluation.rank;
    }
    if (!this.saveProgress.completedMissions.includes(id)) {
      this.saveProgress.completedMissions.push(id);
    }
    void saveState(SAVE_KEY, this.saveProgress);

    this.emit('mission_completed', this.lastEvaluation);
    this.emit('screen_changed', this.screen);
    this.emit('state_changed');
  }

  advanceSim(dtSeconds: number): void {
    if (this.screen !== 'playing' || this.paused) return;

    this.phaseElapsed += dtSeconds;

    if (this.mapNoteTimer > 0) {
      this.mapNoteTimer -= dtSeconds;
      if (this.mapNoteTimer <= 0) {
        this.mapNote = null;
        this.emit('state_changed');
      }
    }

    // Move evacuating residents smoothly toward shelter
    let movedAny = false;
    const speedBonus = this.hazardMapRevealed ? 1.25 : 1.0;
    for (const r of this.residents) {
      if (r.status === 'evacuating') {
        const rate = (r.needsAssistance && !r.assistanceDispatched ? 0.1 : 0.25) * speedBonus;
        r.moveProgress = Math.min(1, r.moveProgress + rate * dtSeconds);
        movedAny = true;
        if (r.moveProgress >= 1) {
          r.status = 'sheltered';
          r.currentFacility = r.targetShelter;
          this.emit('resident_sheltered', r);
          this.emit('state_changed');
        }
      }
    }
    if (movedAny) {
      this.emit('residents_moved');
    }
  }

  computeEvaluation(): EvaluationResult {
    const axisDefs: { key: EvalAxisKey; label: string }[] = [
      { key: 'prep', label: '事前対策' },
      { key: 'evac', label: '避難判断' },
      { key: 'safety', label: '安全対応' },
      { key: 'recovery', label: '復旧・支援' },
    ];

    const axes = axisDefs.map(({ key, label }) => {
      const records = this.choiceHistory.filter((c) => c.category === key);
      if (records.length === 0) return { key, label, score: 50 };
      const avg = Math.round(records.reduce((s, r) => s + r.score, 0) / records.length);
      return { key, label, score: avg };
    });

    const totalScore = Math.round(axes.reduce((s, a) => s + a.score, 0) / axes.length);
    const rank: EvaluationResult['rank'] =
      totalScore >= 88 ? 'S' : totalScore >= 72 ? 'A' : totalScore >= 52 ? 'B' : 'C';

    const goodDecisions: string[] = [];
    const missedPoints: string[] = [];
    const nextTips: string[] = [];

    for (const rec of this.choiceHistory) {
      if (rec.goodNote) goodDecisions.push(rec.goodNote);
      if (rec.missNote) missedPoints.push(rec.missNote);
      if (rec.tipNote) nextTips.push(rec.tipNote);
    }

    if (goodDecisions.length === 0) {
      goodDecisions.push('最後まであきらめずに防災センターの任務をやりとげた！');
    }
    if (missedPoints.length === 0) {
      missedPoints.push('大きな見落としはありませんでした！すばらしい指揮です！');
    }
    if (nextTips.length === 0) {
      nextTips.push('別の災害ミッションにも挑戦して、ちがう災害の対策も学んでみよう！');
    }

    return {
      totalScore,
      rank,
      axes,
      goodDecisions: goodDecisions.slice(0, 4),
      missedPoints: missedPoints.slice(0, 4),
      nextTips: nextTips.slice(0, 3),
      learningNotes: this.scenario.learningNotes,
    };
  }
}
