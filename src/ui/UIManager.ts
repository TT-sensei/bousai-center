import { ALERT_LEVEL_GUIDE, FUTURE_DISASTERS, HAZARD_MAP_PROFILES, ROADS } from '../data/townData';
import { SCENARIOS } from '../data/scenarios';
import type { SimulationEngine } from '../sim/engine';
import type { SoundController } from '../audio/sound';
import type { EventChoiceDef, StatusTabId, Stockpile } from '../types';

const STOCKPILE_LABELS: Record<keyof Stockpile, { label: string; icon: string; unit: string }> = {
  water: { label: '飲料水', icon: '💧', unit: '箱' },
  food: { label: '食料', icon: '🍙', unit: '箱' },
  firstAid: { label: '救急用品', icon: '🩹', unit: 'セット' },
  blankets: { label: '毛布', icon: '🛏️', unit: '組' },
  portableToilet: { label: '携帯トイレ', icon: '🚽', unit: '箱' },
  flashlight: { label: '懐中電灯', icon: '🔦', unit: '本' },
  generator: { label: '発電機', icon: '🔋', unit: '台' },
  staff: { label: 'スタッフ', icon: '🦺', unit: '班' },
};

const WEATHER_LABELS: Record<string, { label: string; icon: string; rain: string }> = {
  sunny: { label: 'はれ', icon: '☀️', rain: '0 mm/h' },
  cloudy: { label: 'くもり（雨雲接近）', icon: '☁️', rain: '5 mm/h' },
  rain: { label: '大雨（警報発表中）', icon: '🌧️', rain: '42 mm/h' },
  heavy_rain: { label: '非常に激しい雨', icon: '⛈️', rain: '75 mm/h' },
  typhoon_storm: { label: '暴風雨（大型台風）', icon: '🌀', rain: '80 mm/h・暴風' },
  snow: { label: '大雪（積雪増加中）', icon: '❄️', rain: '積雪 25 cm・-2℃' },
  blizzard: { label: '猛吹雪（大雪警報）', icon: '🌨️', rain: '積雪 60 cm・-6℃' },
  aftermath: { label: 'くもり（災害後）', icon: '⛅', rain: '0 mm/h' },
};

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

export class UIManager {
  private root: HTMLElement;
  private engine: SimulationEngine;
  private sound: SoundController;
  private sceneReady = false;
  private suddenEntrancePending = false;

  constructor(root: HTMLElement, engine: SimulationEngine, sound: SoundController) {
    this.root = root;
    this.engine = engine;
    this.sound = sound;

    this.engine.on('state_changed', () => this.render());
    this.engine.on('choice_made', ({ choice }: { choice: EventChoiceDef }) => {
      this.sound.playSfx(choice.quality === 'risky' ? 'warning' : 'action_ok');
    });
    this.engine.on('event_started', (ev: { urgent?: boolean; isSuddenEvent?: boolean }) => {
      if (this.engine.screen === 'playing') {
        if (ev.isSuddenEvent) {
          this.suddenEntrancePending = true;
          this.sound.playSuddenAlarm();
        } else {
          this.suddenEntrancePending = false;
          this.sound.playSfx(ev.urgent ? 'warning' : 'alert');
        }
      }
    });
    this.engine.on('quake_shake', () => this.sound.playSfx('quake'));
    this.engine.on('phase_changed', (phase: number) => {
      this.sound.playSfx('phase');
      this.sound.playBgm(phase === 2 ? 'alert' : 'town');
    });
    this.engine.on('mission_completed', () => {
      this.sound.playSfx('complete');
      this.sound.playBgm('town');
    });
    this.engine.on('target_selected', () => {
      this.sound.playSfx('tap');
    });
    this.engine.on('pulse_event_card', () => {
      const card = this.root.querySelector<HTMLElement>('#event-card');
      if (card) {
        card.classList.remove('card-pop');
        void card.offsetWidth;
        card.classList.add('card-pop');
      }
    });

    this.render();
  }

  setSceneReady(): void {
    this.sceneReady = true;
    this.render();
  }

  render(): void {
    if (this.engine.screen === 'title') {
      this.renderTitleScreen();
      return;
    }
    if (this.engine.screen === 'gameover' && this.engine.lastEvaluation) {
      this.renderResultScreen();
      return;
    }
    this.renderGameplayHUD();
  }

  private renderTitleScreen(): void {
    const selectedId = this.engine.selectedScenarioId;
    const cardsHtml = SCENARIOS.map((sc) => {
      const isSelected = sc.id === selectedId;
      const bestRank = this.engine.saveProgress.bestRanks[sc.id];
      return `
        <button type="button" class="mission-card ${isSelected ? 'selected' : ''}" data-select-scenario="${sc.id}">
          <div class="mission-card-head">
            <span class="mission-card-title">${sc.icon} ${sc.title}</span>
            ${bestRank ? `<span class="rank-pill">ランク ${bestRank}</span>` : ''}
          </div>
          <div class="mission-card-desc">${sc.subtitle}</div>
        </button>
      `;
    }).join('');

    const futureHtml = FUTURE_DISASTERS.map(
      (f) => `<span class="future-tag">${f.icon} ${f.name}</span>`,
    ).join('');

    this.root.innerHTML = `
      <div id="title-screen">
        <div class="title-card">
          <div class="title-badge">DISASTER PREVENTION CENTER</div>
          <h1 class="title-main">防災センター</h1>
          <p class="title-sub">イベントを見て判断しよう！街の命を守る指令室</p>
          <div class="tt-guide"><img src="https://tt-sensei.github.io/navi-character-/assets/web/characters/tsuki/expressions/01-normal-smile.webp" alt="案内役つき" onerror="this.style.display='none'"><div class="tt-speech">つきだよ。指令室の判断で、街のみんなを守ろう。まずは備えからだね。</div></div>
          <div class="tt-pills"><span class="tt-pill">小学4年生 社会・防災</span><span class="tt-pill">TT-sensei</span></div>
          <div class="mission-grid">${cardsHtml}</div>
          ${futureHtml ? `<div class="mission-future-row">${futureHtml}</div>` : ''}
          <button type="button" class="btn-primary-cta" id="btn-start-mission" data-action="start" aria-label="Start" ${this.sceneReady ? '' : 'disabled'}>
            ${this.sceneReady ? '▶ 任務をはじめる' : 'じゅんび中...'}
          </button>
        </div>
      </div>
    `;

    this.root.querySelectorAll<HTMLButtonElement>('[data-select-scenario]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.sound.unlock();
        this.sound.playSfx('tap');
        this.engine.selectScenario(btn.dataset.selectScenario!);
      });
    });

    const startMissionNow = () => {
      if (!this.sceneReady || this.engine.screen !== 'title') return;
      this.sound.unlock();
      this.sound.playSfx('phase');
      this.sound.playBgm('town');
      this.engine.startMission(this.engine.selectedScenarioId);
    };

    this.root.querySelector<HTMLButtonElement>('#btn-start-mission')?.addEventListener('click', startMissionNow);

    const onKeyDown = (e: KeyboardEvent) => {
      if (this.engine.screen !== 'title') {
        window.removeEventListener('keydown', onKeyDown);
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        window.removeEventListener('keydown', onKeyDown);
        startMissionNow();
      }
    };
    window.addEventListener('keydown', onKeyDown, { once: true });
  }

  private renderGameplayHUD(): void {
    const phase = this.engine.phase;
    const phaseShort =
      phase === 1 ? 'PHASE 1 事前対策' : phase === 2 ? 'PHASE 2 緊急対応' : 'PHASE 3 復旧・支援';

    const phaseEvents = this.engine.getPhaseEvents(phase);
    const stepNum = Math.min(this.engine.eventIndex + 1, phaseEvents.length);
    const muted = this.sound.isMuted();

    const curEv = this.engine.getCurrentEvent();
    const isSuddenActive = Boolean(curEv?.isSuddenEvent && !this.engine.pendingFeedback);
    const playEntrance = isSuddenActive && this.suddenEntrancePending;
    if (playEntrance) {
      this.suddenEntrancePending = false;
    }

    const suddenFrameHtml = isSuddenActive
      ? `<div id="sudden-alert-frame" class="${playEntrance ? 'sudden-frame-flash' : ''}" aria-hidden="true"></div>`
      : '';

    const suddenBannerHtml =
      isSuddenActive && !this.engine.statusModalTab
        ? `
          <div id="sudden-alert-banner" class="${playEntrance ? 'sudden-banner-enter' : ''}" role="alert">
            <span class="siren-icon">🚨</span>
            <span class="sudden-banner-text">緊急速報！突発イベント発生！</span>
            <span class="siren-icon">🚨</span>
          </div>
        `
        : '';

    const mapNoteHtml =
      this.engine.mapNote && !this.engine.statusModalTab
        ? `<div id="map-note" class="interactive">${this.engine.mapNote}</div>`
        : '';

    const canToggleHazard = phase === 1 || this.engine.hazardMapRevealed;
    const hazardBtnHtml = canToggleHazard
      ? `<button type="button" class="btn-hazard-toggle ${this.engine.hazardOverlayOpen ? 'active' : ''}" id="btn-toggle-hazard" aria-pressed="${this.engine.hazardOverlayOpen}">🗺️ ハザードマップ</button>`
      : '';

    const hazardLegendHtml =
      this.engine.hazardOverlayOpen && !this.engine.statusModalTab
        ? this.buildHazardLegendHtml()
        : '';

    const eventCardHtml = this.engine.pendingFeedback
      ? this.buildFeedbackCardHtml()
      : this.buildEventChoiceCardHtml(playEntrance);

    const statusModalHtml = this.engine.statusModalTab
      ? this.buildStatusModalHtml(this.engine.statusModalTab)
      : '';

    const mapZoomHtml = !this.engine.statusModalTab
      ? `
        <div id="map-zoom-controls" class="interactive" aria-label="地図の拡大・縮小">
          <button type="button" class="btn-zoom" id="btn-zoom-in" title="まちを大きく見る" aria-label="拡大">＋</button>
          <button type="button" class="btn-zoom" id="btn-zoom-out" title="まちを小さく見る" aria-label="縮小">－</button>
          <button type="button" class="btn-zoom btn-zoom-reset" id="btn-zoom-reset" title="まち全体を見る" aria-label="全体表示">全体</button>
        </div>
      `
      : '';

    this.root.innerHTML = `
      ${suddenFrameHtml}
      <div id="top-hud">
        <div class="hud-group interactive">
          <div class="hud-pill phase-badge phase-${phase}">${phaseShort}</div>
          <div class="hud-pill step-pill">イベント ${stepNum}/${phaseEvents.length}</div>
          <div class="hud-pill alert-pill alert-lv-${this.engine.alertLevel}">警戒Lv.${this.engine.alertLevel}</div>
        </div>
        <div class="hud-group interactive">
          ${hazardBtnHtml}
          <button type="button" class="btn-status-sheet" id="btn-open-status">📊 街のようす</button>
          <button type="button" class="btn-icon" id="btn-mute" title="おとのオン/オフ">${muted ? '🔇' : '🔊'}</button>
          <button type="button" class="btn-icon" id="btn-home" title="タイトルへ">🏠</button>
        </div>
      </div>

      ${suddenBannerHtml}
      ${mapNoteHtml}
      ${mapZoomHtml}

      <div id="workspace-layer">
        ${hazardLegendHtml}
        ${eventCardHtml}
      </div>

      ${statusModalHtml}
    `;

    this.bindGameplayEvents();
  }

  private buildHazardLegendHtml(): string {
    const profile = HAZARD_MAP_PROFILES[this.engine.scenario.disasterType];
    if (!profile) return '';

    const highCss = hexToCss(profile.highColorHex);
    const medCss = hexToCss(profile.mediumColorHex);

    const itemsHtml = profile.items
      .map((item) => {
        const mitigated = Boolean(
          item.mitigationPrepFlag && this.engine.prepFlags.has(item.mitigationPrepFlag),
        );
        const dotColor = mitigated ? '#16a34a' : item.risk === 'high' ? highCss : medCss;
        const badgeHtml = mitigated
          ? `<span class="hz-badge hz-done">✓ 対策済み</span>`
          : item.risk === 'high'
            ? `<span class="hz-badge hz-high">危険：高</span>`
            : `<span class="hz-badge hz-med">危険：中</span>`;
        return `
          <div class="hz-item ${mitigated ? 'mitigated' : ''}">
            <div class="hz-item-head">
              <span class="hz-dot" style="background:${dotColor};"></span>
              <span class="hz-name">${item.zoneName}</span>
              ${badgeHtml}
            </div>
            <div class="hz-hint">💡 ${item.mitigationHint}</div>
          </div>
        `;
      })
      .join('');

    return `
      <div id="hazard-legend" class="interactive" role="region" aria-label="ハザードマップ・危険度予測">
        <div class="hz-header">
          <span class="hz-title">🗺️ ${profile.title}</span>
          <button type="button" class="hz-close" id="btn-close-hazard" aria-label="閉じる">✕</button>
        </div>
        <div class="hz-swatches">
          <span class="hz-swatch"><i style="background:${highCss};"></i>${profile.highLabel}</span>
          <span class="hz-swatch"><i style="background:${medCss};"></i>${profile.mediumLabel}</span>
          <span class="hz-swatch"><i style="background:#22c55e;"></i>安全・対策済み</span>
        </div>
        <div class="hz-list">${itemsHtml}</div>
      </div>
    `;
  }

  private buildEventChoiceCardHtml(playSuddenEntrance = false): string {
    const ev = this.engine.getCurrentEvent();
    if (!ev) return '';

    let prepNoteHtml = '';
    if (ev.prepCheckFlag) {
      const hasPrep = this.engine.prepFlags.has(ev.prepCheckFlag);
      if (hasPrep && ev.prepReadyNote) {
        prepNoteHtml = `<div class="prep-callout prep-good">${ev.prepReadyNote}</div>`;
      } else if (!hasPrep && ev.prepMissingNote) {
        prepNoteHtml = `<div class="prep-callout prep-warn">${ev.prepMissingNote}</div>`;
      }
    }

    const shuffledChoices = [...ev.choices];
    for (let i = shuffledChoices.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [shuffledChoices[i], shuffledChoices[j]] = [shuffledChoices[j], shuffledChoices[i]]; }
    const choicesHtml = shuffledChoices
      .map(
        (c) => `
        <button type="button" class="choice-btn" data-choose-option="${c.id}">
          <span class="choice-ico">${c.icon}</span>
          <span class="choice-text">
            <span class="choice-label">${c.label}</span>
            <span class="choice-sub">${c.sublabel}</span>
          </span>
        </button>
      `,
      )
      .join('');

    const suddenRibbonHtml = ev.isSuddenEvent
      ? `
        <div class="sudden-card-ribbon">
          <span class="sudden-ribbon-left">
            <span class="siren-icon">🚨</span>
            <span>緊急事態発生！いますぐ判断しよう！</span>
          </span>
          <span class="sudden-badge">⚡ 突発</span>
        </div>
      `
      : '';

    const classes = [
      'interactive',
      ev.urgent ? 'event-urgent' : '',
      ev.isSuddenEvent ? 'event-sudden' : '',
      playSuddenEntrance ? 'sudden-card-enter' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return `
      <div id="event-card" class="${classes}">
        ${suddenRibbonHtml}
        <div class="event-card-top">
          <span class="event-sender">${ev.isSuddenEvent ? '⚡' : ev.urgent ? '🚨' : '📻'} ${ev.sender}</span>
          <span class="event-spot-tag">${ev.markerText}</span>
        </div>
        <h2 class="event-title">${ev.title}</h2>
        <p class="event-desc">${ev.description}</p>
        ${prepNoteHtml}
        <div class="choice-list">${choicesHtml}</div>
      </div>
    `;
  }

  private buildFeedbackCardHtml(): string {
    const fb = this.engine.pendingFeedback;
    if (!fb) return '';

    const toneClass =
      fb.choice.quality === 'best'
        ? 'fb-best'
        : fb.choice.quality === 'ok'
          ? 'fb-ok'
          : 'fb-risky';

    const nextLabel = fb.isLastInMission
      ? '振り返りを見る ★'
      : fb.isLastInPhase
        ? this.engine.phase === 1
          ? 'PHASE 2：災害発生へ ▶'
          : 'PHASE 3：復旧・支援へ ▶'
        : '次のイベントへ ▶';

    return `
      <div id="event-card" class="interactive feedback-card ${toneClass}">
        <div class="event-card-top">
          <span class="event-sender">📋 判断の結果</span>
          <span class="event-spot-tag">${fb.event.markerText}</span>
        </div>
        <h2 class="event-title">${fb.resultTitle}</h2>
        <p class="event-desc">${fb.resultText}</p>
        ${fb.prepBonusText ? `<div class="prep-callout prep-good">✨ ${fb.prepBonusText}</div>` : ''}
        <div class="prep-callout">🌙 つき：${fb.choice.quality === 'best' ? 'いい判断！なぜこの判断がよかったと思う？' : fb.choice.quality === 'ok' ? '次はどうしたら、もっと安全にできるかな？' : 'ちょっと危なかったね。何を見落としていたと思う？'}</div>
        <button type="button" class="btn-continue-event" id="btn-continue-event">${nextLabel}</button>
      </div>
    `;
  }

  private buildStatusModalHtml(activeTab: StatusTabId): string {
    const tabs: { id: StatusTabId; label: string }[] = [
      { id: 'town', label: '🌤️ 街・気象' },
      { id: 'residents', label: '👨‍👩‍👧 住民' },
      { id: 'stockpile', label: '📦 備蓄' },
      { id: 'alerts', label: '📢 警戒レベル' },
    ];

    const tabsHtml = tabs
      .map(
        (t) => `
        <button type="button" class="status-tab-btn ${activeTab === t.id ? 'active' : ''}" data-status-tab="${t.id}">
          ${t.label}
        </button>
      `,
      )
      .join('');

    let body = '';
    if (activeTab === 'town') {
      const w = WEATHER_LABELS[this.engine.weather] ?? WEATHER_LABELS.sunny;
      const riverStatus =
        this.engine.riverLevel >= 80
          ? '危険水位！'
          : this.engine.riverLevel >= 60
            ? '警戒水位（上昇中）'
            : '平常水位';
      const floodedRoads = ROADS.filter((r) => this.engine.roads[r.id]?.flooded).map((r) => r.name);
      const icyRoads = ROADS.filter(
        (r) => this.engine.roads[r.id]?.icy || this.engine.roads[r.id]?.snowBlocked,
      ).map((r) => r.name);
      const debrisRoads = ROADS.filter((r) => this.engine.roads[r.id]?.debrisBlocked).map((r) => r.name);
      const crackedRoads = ROADS.filter((r) => this.engine.roads[r.id]?.cracked).map((r) => r.name);
      const roadIssues: string[] = [];
      if (floodedRoads.length > 0) roadIssues.push(`冠水：${floodedRoads.join('・')}`);
      if (icyRoads.length > 0) roadIssues.push(`凍結・大雪：${icyRoads.join('・')}`);
      if (debrisRoads.length > 0) roadIssues.push(`倒木・土砂：${debrisRoads.join('・')}`);
      if (crackedRoads.length > 0) roadIssues.push(`ひび割れ：${crackedRoads.join('・')}`);
      body = `
        <div class="info-grid">
          <div class="info-box"><div class="info-box-label">現在の天気</div><div class="info-box-val">${w.icon} ${w.label}</div></div>
          <div class="info-box"><div class="info-box-label">雨量・積雪・風</div><div class="info-box-val">${w.rain}</div></div>
          <div class="info-box"><div class="info-box-label">あおかわ水位</div><div class="info-box-val">${this.engine.riverLevel}%</div><div style="font-size:12px;color:#475569;">${riverStatus}</div></div>
          <div class="info-box"><div class="info-box-label">地震の観測</div><div class="info-box-val">${this.engine.quakeMagnitude}</div></div>
          <div class="info-box"><div class="info-box-label">ハザードマップ</div><div class="info-box-val" style="font-size:14px;">${this.engine.hazardMapRevealed ? '✓ マップに表示中' : '未確認'}</div></div>
          <div class="info-box"><div class="info-box-label">道路の被害</div><div class="info-box-val" style="font-size:13px;">${
            roadIssues.length > 0 ? roadIssues.join(' / ') : '通行障害なし'
          }</div></div>
        </div>
      `;
    } else if (activeTab === 'residents') {
      body = this.engine.residents
        .map((r) => {
          const stLabel =
            r.status === 'sheltered'
              ? '🟢 避難所に到着'
              : r.status === 'safe_after'
                ? '🟢 安全確認・生活再開支援中'
                : r.status === 'evacuating'
                  ? '🟡 避難所へ移動中'
                  : r.status === 'needs_help'
                    ? '🔴 避難支援が必要！'
                    : '⚪ 自宅で待機中';
          return `
            <div class="list-row">
              <div class="list-row-main">
                <div class="list-row-title">${r.icon} ${r.name}（${r.count}人）</div>
                <div class="list-row-sub">${stLabel} ／ ${r.note}</div>
              </div>
            </div>
          `;
        })
        .join('');
    } else if (activeTab === 'stockpile') {
      body = `
        <div class="info-grid">
          ${(Object.keys(STOCKPILE_LABELS) as (keyof Stockpile)[])
            .map((k) => {
              const info = STOCKPILE_LABELS[k];
              return `
                <div class="info-box">
                  <div class="info-box-label">${info.icon} ${info.label}</div>
                  <div class="info-box-val">${this.engine.stockpile[k]} <span style="font-size:13px;font-weight:700;">${info.unit}</span></div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    } else if (activeTab === 'alerts') {
      body = `
        <div style="background:#fef2f2; border:2px solid #fca5a5; border-radius:12px; padding:10px 12px; margin-bottom:10px; font-weight:800; color:#991b1b; font-size:14px;">
          💡 警戒レベル5を待たず、高齢者等はレベル3で、全員がレベル4までに避難しましょう！
        </div>
        ${ALERT_LEVEL_GUIDE.map(
          (g) => `
          <div class="alert-guide-row ${g.colorClass} ${this.engine.alertLevel === g.level ? 'active' : ''}">
            <strong style="min-width:74px;">レベル ${g.level}</strong>
            <div><strong>${g.name}</strong><br>${g.desc}</div>
          </div>
        `,
        ).join('')}
      `;
    }

    return `
      <div id="info-panel-backdrop" class="interactive">
        <div id="info-panel">
          <div class="panel-header">
            <h3 class="panel-title">📊 街のようす</h3>
            <button type="button" class="btn-close-sm" id="btn-close-panel">✕</button>
          </div>
          <div class="status-tab-row">${tabsHtml}</div>
          <div class="panel-body">${body}</div>
        </div>
      </div>
    `;
  }

  private renderResultScreen(): void {
    const ev = this.engine.lastEvaluation!;
    const evalBarsHtml = ev.axes
      .map(
        (a) => `
        <div class="eval-item">
          <div style="display:flex;justify-content:space-between;font-weight:800;font-size:14px;">
            <span>${a.label}</span>
            <span>${a.score} 点</span>
          </div>
          <div class="eval-bar-bg">
            <div class="eval-bar-fill" style="width:${a.score}%;"></div>
          </div>
        </div>
      `,
      )
      .join('');

    this.root.innerHTML = `
      <div id="result-screen">
        <div class="result-card">
          <div class="result-header">
            <div>
              <div class="title-badge" style="margin-bottom:4px;">MISSION RESULT / 振り返り</div>
              <h2 style="margin:0;font-size:23px;">${this.engine.scenario.icon} ${this.engine.scenario.title} 完了！</h2>
              <div style="font-size:15px;color:#475569;font-weight:700;">総合スコア：${ev.totalScore} 点</div>
            </div>
            <div class="result-rank-box">${ev.rank}</div>
          </div>

          <div class="eval-grid">${evalBarsHtml}</div>

          <div class="reflect-section">
            <div class="reflect-box reflect-good">
              <h4>🌟 よかった判断</h4>
              <ul>${ev.goodDecisions.map((t) => `<li>${t}</li>`).join('')}</ul>
            </div>
            <div class="reflect-box reflect-miss">
              <h4>🔍 見落としたポイント</h4>
              <ul>${ev.missedPoints.map((t) => `<li>${t}</li>`).join('')}</ul>
            </div>
            <div class="reflect-box reflect-tip">
              <h4>💡 次回のヒント</h4>
              <ul>${ev.nextTips.map((t) => `<li>${t}</li>`).join('')}</ul>
            </div>
          </div>

          <div class="learning-note">
            <strong>📘 今回のミッションで学んだこと・防災メモ</strong>
            <ul style="margin:6px 0 0;padding-left:18px;">
              ${ev.learningNotes.map((n) => `<li>${n}</li>`).join('')}
            </ul>
          </div>

          <div class="result-actions">
            <button type="button" class="btn-primary-cta" id="btn-retry-mission" style="max-width:240px;">もう一度挑戦する</button>
            <button type="button" class="btn-primary-cta" id="btn-back-title" style="max-width:240px;background:linear-gradient(180deg,#64748b 0%,#475569 100%);box-shadow:0 6px 0 #334155;">別の任務を選ぶ</button>
          </div>
        </div>
      </div>
    `;

    this.root.querySelector('#btn-retry-mission')?.addEventListener('click', () => {
      this.sound.playSfx('phase');
      this.engine.startMission(this.engine.scenario.id);
    });
    this.root.querySelector('#btn-back-title')?.addEventListener('click', () => {
      this.sound.playSfx('tap');
      this.engine.returnToTitle();
    });
  }

  private bindGameplayEvents(): void {
    this.root.querySelector('#btn-toggle-hazard')?.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playSfx('panel');
      this.engine.toggleHazardMap();
    });

    this.root.querySelector('#btn-close-hazard')?.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playSfx('tap');
      this.engine.toggleHazardMap(false);
    });

    this.root.querySelector('#btn-open-status')?.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playSfx('panel');
      this.engine.openStatusModal('town');
    });

    this.root.querySelector('#btn-mute')?.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.toggleMute();
      this.render();
    });

    this.root.querySelector('#btn-home')?.addEventListener('click', () => {
      this.sound.playSfx('tap');
      this.sound.playBgm('town');
      this.engine.returnToTitle();
    });

    this.root.querySelector('#btn-zoom-in')?.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playSfx('tap');
      this.engine.emit('camera_zoom', 'in');
    });

    this.root.querySelector('#btn-zoom-out')?.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playSfx('tap');
      this.engine.emit('camera_zoom', 'out');
    });

    this.root.querySelector('#btn-zoom-reset')?.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playSfx('tap');
      this.engine.emit('camera_zoom', 'reset');
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-choose-option]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.sound.unlock();
        this.engine.chooseOption(btn.dataset.chooseOption!);
      });
    });

    this.root.querySelector('#btn-continue-event')?.addEventListener('click', () => {
      this.sound.unlock();
      this.sound.playSfx('tap');
      this.engine.continueFromFeedback();
    });

    this.root.querySelector('#btn-close-panel')?.addEventListener('click', () => {
      this.sound.playSfx('tap');
      this.engine.openStatusModal(null);
    });

    this.root.querySelector('#info-panel-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        this.sound.playSfx('tap');
        this.engine.openStatusModal(null);
      }
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-status-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.sound.playSfx('tap');
        this.engine.statusModalTab = btn.dataset.statusTab as StatusTabId;
        this.render();
      });
    });
  }
}
