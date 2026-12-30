import Phaser from 'phaser';
import { FACILITIES, HAZARD_MAP_PROFILES, ROADS, TOWN_GRID_SIZE } from '../data/townData';
import type {
  EventChoiceDef,
  FacilityDef,
  FacilityId,
  GameEventDef,
  ResidentGroup,
  TargetSelection,
  WeatherState,
} from '../types';
import type { SimulationEngine } from '../sim/engine';
import {
  TownAnimator,
  buildFacilityPath,
  getFacilityRoadAccess,
  getRoadCoord,
  samplePath,
  type GridCoord,
} from './TownEffects';

const TILE_W = 148;
const TILE_H = 88;

interface RainDrop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  len: number;
  layer: 0 | 1; // 0 = far fine rain, 1 = near bold driving rain
}

interface SnowFlake {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  phase: number;
  layer: 0 | 1;
}

interface SpeechBubble {
  text: Phaser.GameObjects.Text;
  baseX: number;
  baseY: number;
  life: number;
  maxLife: number;
  phase: number;
}

interface WindStreak {
  x: number;
  y: number;
  vx: number;
  vy: number;
  len: number;
  alpha: number;
  curve: number;
  phase: number;
  thickness: number;
}

interface WindDebris {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vRot: number;
  wobblePhase: number;
  color: number;
  kind: 'leaf' | 'petal' | 'twig';
}

interface MistBand {
  x: number;
  y: number;
  w: number;
  h: number;
  speed: number;
  alpha: number;
}

interface SkyCloud {
  x: number;
  y: number;
  w: number;
  h: number;
  speed: number;
  alpha: number;
  layer: 0 | 1;
}

interface FloatingPopup {
  text: Phaser.GameObjects.Text;
  vy: number;
  life: number;
  maxLife: number;
}

export class TownScene extends Phaser.Scene {
  private engine!: SimulationEngine;
  private skyGfx!: Phaser.GameObjects.Graphics;
  private worldContainer!: Phaser.GameObjects.Container;
  private terrainGfx!: Phaser.GameObjects.Graphics;
  private riverGfx!: Phaser.GameObjects.Graphics;
  private overlayGfx!: Phaser.GameObjects.Graphics;
  private spotlightGfx!: Phaser.GameObjects.Graphics;
  private entityGfx!: Phaser.GameObjects.Graphics;
  private particleGfx!: Phaser.GameObjects.Graphics;
  private weatherGfx!: Phaser.GameObjects.Graphics;

  private animator = new TownAnimator();
  private buildingSprites = new Map<FacilityId, Phaser.GameObjects.Image>();
  private buildingBasePos = new Map<FacilityId, { x: number; y: number }>();
  private buildingBounce = new Map<FacilityId, number>();
  private badgeTexts = new Map<string, Phaser.GameObjects.Text>();
  private labelTexts = new Map<string, Phaser.GameObjects.Text>();
  private residentStatusTexts = new Map<string, Phaser.GameObjects.Text>();
  private activeMarkerText!: Phaser.GameObjects.Text;
  private floatingPopups: FloatingPopup[] = [];
  private speechBubbles: SpeechBubble[] = [];

  private rainDrops: RainDrop[] = [];
  private snowFlakes: SnowFlake[] = [];
  private windStreaks: WindStreak[] = [];
  private windDebris: WindDebris[] = [];
  private mistBands: MistBand[] = [];
  private skyClouds: SkyCloud[] = [];
  private residentPathCache = new Map<string, GridCoord[]>();

  private waterWavePhase = 0;
  private displayedRiverLevel = 20;
  private pulseTime = 0;
  private quakeWobble = 0;
  private suddenFlashTimer = 0;
  private suddenShockwaveTimer = 0;
  private gustIntensity = 0;
  private markerPopTimer = 0;
  private hazardFxAccum = 0;

  // Interactive camera framing, pan & zoom state
  private baseScale = 1;
  private baseX = 0;
  private baseY = 0;
  private userZoom = 1;
  private targetZoom = 1;
  private panX = 0;
  private panY = 0;
  private targetPanX = 0;
  private targetPanY = 0;
  private activePointers = new Map<number, { x: number; y: number }>();
  private dragPointerId: number | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragStartPanX = 0;
  private dragStartPanY = 0;
  private didDrag = false;
  private pinchStartDist = 0;
  private pinchStartZoom = 1;
  private lastAppliedWorldScale = 0;

  private onReadyCallback?: () => void;
  private boundOnResize?: () => void;
  private boundOnState?: () => void;
  private boundOnScreen?: () => void;
  private boundOnQuake?: () => void;
  private boundOnChoiceMade?: (payload: { event: GameEventDef; choice: EventChoiceDef }) => void;
  private boundOnEventStarted?: (ev: GameEventDef) => void;
  private boundOnResidentSheltered?: (r: ResidentGroup) => void;
  private boundOnMissionStarted?: () => void;
  private boundOnCameraZoom?: (action: 'in' | 'out' | 'reset') => void;

  constructor() {
    super({ key: 'TownScene' });
  }

  setEngine(engine: SimulationEngine, onReady?: () => void): void {
    this.engine = engine;
    this.onReadyCallback = onReady;
  }

  private getDpr(): number {
    return 1 / (this.scale.zoom || 1);
  }

  preload(): void {
    const keys = [
      'bldg_residential',
      'bldg_elementary',
      'bldg_junior_high',
      'bldg_shopping',
      'bldg_station',
      'bldg_park',
      'bldg_shelter',
      'bldg_warehouse',
      'bldg_fire_station',
      'bldg_hospital',
      'bldg_hill',
      'bldg_command_center',
    ];
    for (const key of keys) {
      if (!this.textures.exists(key)) {
        this.load.image(key, `assets/sprites/${key}.webp`);
      }
    }
  }

  create(): void {
    this.buildingSprites.clear();
    this.buildingBasePos.clear();
    this.buildingBounce.clear();
    this.badgeTexts.clear();
    this.labelTexts.clear();
    this.residentStatusTexts.clear();
    this.residentPathCache.clear();
    this.floatingPopups = [];
    this.speechBubbles = [];
    this.animator.reset();
    this.displayedRiverLevel = this.engine?.riverLevel ?? 20;
    this.quakeWobble = 0;
    this.markerPopTimer = 0;
    this.userZoom = 1;
    this.targetZoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.targetPanX = 0;
    this.targetPanY = 0;
    this.activePointers.clear();
    this.dragPointerId = null;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.dragStartPanX = 0;
    this.dragStartPanY = 0;
    this.didDrag = false;
    this.pinchStartDist = 0;
    this.pinchStartZoom = 1;
    this.lastAppliedWorldScale = 0;

    // Full-screen dynamic sky backdrop (prevents dark void behind miniature town)
    this.skyGfx = this.add.graphics();
    this.skyGfx.setDepth(-100);

    this.worldContainer = this.add.container(0, 0);
    this.worldContainer.setDepth(0);

    this.terrainGfx = this.add.graphics();
    this.riverGfx = this.add.graphics();
    this.overlayGfx = this.add.graphics();
    this.spotlightGfx = this.add.graphics();
    this.entityGfx = this.add.graphics();
    this.particleGfx = this.add.graphics();

    this.worldContainer.add([
      this.terrainGfx,
      this.riverGfx,
      this.overlayGfx,
      this.spotlightGfx,
    ]);

    this.drawBaseTownTerrain();
    this.createBuildingsAndLabels();

    // World particles render above buildings and labels
    this.worldContainer.add(this.particleGfx);

    // Single prominent floating marker for the current active event target
    this.activeMarkerText = this.add.text(0, 0, '', {
      fontFamily: 'VarelaRound, Hiragino Maru Gothic ProN, Yu Gothic, sans-serif',
      fontSize: '22px',
      fontStyle: 'bold',
      color: '#ffffff',
      backgroundColor: '#ea580c',
      padding: { x: 12, y: 6 },
      resolution: 2,
    });
    this.activeMarkerText.setOrigin(0.5, 1);
    this.activeMarkerText.setVisible(false);
    this.worldContainer.add(this.activeMarkerText);

    this.weatherGfx = this.add.graphics();
    this.weatherGfx.setDepth(1000);

    this.initAtmosphericPools();

    // Enable second pointer for 2-finger pinch zoom on phones/tablets
    this.input.addPointer(1);
    this.setupCameraInput();

    this.boundOnResize = () => this.layoutCamera();
    this.scale.on('resize', this.boundOnResize);

    this.boundOnState = () => this.refreshDynamicVisuals();
    this.engine.on('state_changed', this.boundOnState);

    this.boundOnScreen = () => {
      this.resetCameraView(true);
      this.layoutCamera();
      requestAnimationFrame(() => {
        if (this.scene?.isActive()) this.layoutCamera();
      });
    };
    this.engine.on('screen_changed', this.boundOnScreen);

    this.boundOnQuake = () => this.triggerQuakeEffects();
    this.engine.on('quake_shake', this.boundOnQuake);

    this.boundOnChoiceMade = (payload) => this.handleChoiceFeedback(payload.event, payload.choice);
    this.engine.on('choice_made', this.boundOnChoiceMade);

    this.boundOnEventStarted = (ev) => this.handleEventStarted(ev);
    this.engine.on('event_started', this.boundOnEventStarted);

    this.boundOnResidentSheltered = (r) => this.handleResidentSheltered(r);
    this.engine.on('resident_sheltered', this.boundOnResidentSheltered);

    this.boundOnMissionStarted = () => {
      this.animator.reset();
      this.residentPathCache.clear();
      this.clearResidentAndSpeechBubbles();
      this.displayedRiverLevel = this.engine.riverLevel;
      this.quakeWobble = 0;
      this.resetCameraView(true);
      this.layoutCamera();
      requestAnimationFrame(() => {
        if (this.scene?.isActive()) this.layoutCamera();
      });
    };
    this.engine.on('mission_started', this.boundOnMissionStarted);

    this.boundOnCameraZoom = (action) => {
      if (action === 'in') {
        this.zoomBy(0.28);
      } else if (action === 'out') {
        this.zoomBy(-0.28);
      } else {
        this.resetCameraView(false);
      }
    };
    this.engine.on('camera_zoom', this.boundOnCameraZoom);

    this.events.once('shutdown', () => {
      this.clearResidentAndSpeechBubbles();
      if (this.boundOnResize) this.scale.off('resize', this.boundOnResize);
      if (this.boundOnState) this.engine.off('state_changed', this.boundOnState);
      if (this.boundOnScreen) this.engine.off('screen_changed', this.boundOnScreen);
      if (this.boundOnQuake) this.engine.off('quake_shake', this.boundOnQuake);
      if (this.boundOnChoiceMade) this.engine.off('choice_made', this.boundOnChoiceMade);
      if (this.boundOnEventStarted) this.engine.off('event_started', this.boundOnEventStarted);
      if (this.boundOnResidentSheltered) {
        this.engine.off('resident_sheltered', this.boundOnResidentSheltered);
      }
      if (this.boundOnMissionStarted) this.engine.off('mission_started', this.boundOnMissionStarted);
      if (this.boundOnCameraZoom) this.engine.off('camera_zoom', this.boundOnCameraZoom);
    });

    this.layoutCamera();
    this.refreshDynamicVisuals();
    this.onReadyCallback?.();
  }

  private clearResidentAndSpeechBubbles(): void {
    for (const txt of this.residentStatusTexts.values()) {
      txt.destroy();
    }
    this.residentStatusTexts.clear();
    for (const b of this.speechBubbles) {
      b.text.destroy();
    }
    this.speechBubbles = [];
  }

  private initAtmosphericPools(): void {
    const w = Math.max(1280, this.scale.width);
    const h = Math.max(900, this.scale.height);

    this.rainDrops = [];
    for (let i = 0; i < 240; i++) {
      const layer: 0 | 1 = i < 150 ? 0 : 1;
      this.rainDrops.push({
        x: Math.random() * (w + 300),
        y: Math.random() * h,
        vx: layer === 1 ? -170 - Math.random() * 110 : -115 - Math.random() * 75,
        vy: layer === 1 ? 660 + Math.random() * 320 : 460 + Math.random() * 220,
        len: layer === 1 ? 22 + Math.random() * 22 : 13 + Math.random() * 14,
        layer,
      });
    }

    this.snowFlakes = [];
    for (let i = 0; i < 190; i++) {
      const layer: 0 | 1 = i < 115 ? 0 : 1;
      this.snowFlakes.push({
        x: Math.random() * (w + 200),
        y: Math.random() * h,
        vx: layer === 1 ? -42 - Math.random() * 38 : -20 - Math.random() * 22,
        vy: layer === 1 ? 92 + Math.random() * 68 : 54 + Math.random() * 44,
        radius: layer === 1 ? 3.2 + Math.random() * 2.8 : 1.7 + Math.random() * 1.6,
        alpha: layer === 1 ? 0.78 + Math.random() * 0.2 : 0.45 + Math.random() * 0.3,
        phase: Math.random() * Math.PI * 2,
        layer,
      });
    }

    this.windStreaks = [];
    for (let i = 0; i < 42; i++) {
      this.windStreaks.push({
        x: Math.random() * (w + 260),
        y: Math.random() * h,
        vx: -760 - Math.random() * 520,
        vy: 110 + Math.random() * 130,
        len: 95 + Math.random() * 155,
        alpha: 0.22 + Math.random() * 0.42,
        curve: (Math.random() - 0.5) * 26,
        phase: Math.random() * Math.PI * 2,
        thickness: 1.6 + Math.random() * 1.8,
      });
    }

    const debrisPalette = [0x22c55e, 0x4ade80, 0x84cc16, 0x65a30d, 0xa16207, 0xd97706];
    this.windDebris = [];
    for (let i = 0; i < 26; i++) {
      const kind: 'leaf' | 'petal' | 'twig' = i % 5 === 0 ? 'twig' : i % 4 === 0 ? 'petal' : 'leaf';
      this.windDebris.push({
        x: Math.random() * (w + 200),
        y: Math.random() * h,
        vx: -380 - Math.random() * 340,
        vy: 75 + Math.random() * 125,
        size: kind === 'twig' ? 7 + Math.random() * 5 : 4.5 + Math.random() * 4.5,
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() > 0.5 ? 1 : -1) * (5 + Math.random() * 8),
        wobblePhase: Math.random() * Math.PI * 2,
        color:
          kind === 'twig'
            ? 0x78350f
            : kind === 'petal'
              ? 0xfef08a
              : debrisPalette[i % debrisPalette.length],
        kind,
      });
    }

    this.mistBands = [];
    for (let i = 0; i < 6; i++) {
      this.mistBands.push({
        x: Math.random() * w,
        y: (0.12 + (i / 6) * 0.78) * h,
        w: 360 + Math.random() * 340,
        h: 70 + Math.random() * 65,
        speed: 140 + Math.random() * 160,
        alpha: 0.06 + Math.random() * 0.06,
      });
    }

    this.skyClouds = [];
    for (let i = 0; i < 14; i++) {
      const layer: 0 | 1 = i < 7 ? 0 : 1;
      this.skyClouds.push({
        x: Math.random() * w,
        y: (layer === 0 ? 0.03 + Math.random() * 0.22 : 0.1 + Math.random() * 0.28) * h,
        w: (layer === 0 ? 150 : 105) + Math.random() * 130,
        h: (layer === 0 ? 44 : 30) + Math.random() * 28,
        speed: (layer === 0 ? 10 : 18) + Math.random() * 18,
        alpha: layer === 0 ? 0.52 + Math.random() * 0.28 : 0.42 + Math.random() * 0.32,
        layer,
      });
    }
  }

  private gridToIso(gx: number, gy: number): { x: number; y: number } {
    return {
      x: (gx - gy) * (TILE_W / 2),
      y: (gx + gy) * (TILE_H / 2),
    };
  }

  private isoToGrid(wx: number, wy: number): { gx: number; gy: number } {
    const gx = (wx / (TILE_W / 2) + wy / (TILE_H / 2)) / 2;
    const gy = (wy / (TILE_H / 2) - wx / (TILE_W / 2)) / 2;
    return { gx, gy };
  }

  private drawIsoDiamond(
    g: Phaser.GameObjects.Graphics,
    gx: number,
    gy: number,
    fillColor: number,
    alpha = 1,
    strokeColor?: number,
    strokeWidth = 1,
  ): void {
    const c = this.gridToIso(gx, gy);
    const hw = TILE_W / 2;
    const hh = TILE_H / 2;
    g.fillStyle(fillColor, alpha);
    g.beginPath();
    g.moveTo(c.x, c.y - hh);
    g.lineTo(c.x + hw, c.y);
    g.lineTo(c.x, c.y + hh);
    g.lineTo(c.x - hw, c.y);
    g.closePath();
    g.fillPath();
    if (strokeColor !== undefined) {
      g.lineStyle(strokeWidth, strokeColor, alpha);
      g.strokePath();
    }
  }

  private drawSkyBackdrop(dt: number): void {
    const g = this.skyGfx;
    g.clear();
    const w = this.scale.width;
    const h = this.scale.height;
    const dpr = this.getDpr();
    const weather: WeatherState = this.engine?.weather ?? 'sunny';
    const dType = this.engine?.scenario?.disasterType;
    const isPlaying = this.engine?.screen === 'playing';
    const isRainScenario = dType === 'flood' || dType === 'typhoon' || dType === 'landslide';
    const isApproachingStorm = isPlaying && weather === 'cloudy' && isRainScenario;
    const isStormy =
      weather === 'rain' ||
      weather === 'heavy_rain' ||
      weather === 'typhoon_storm' ||
      weather === 'blizzard';
    const isSnowScenario = isPlaying && dType === 'snow';

    // Rich vertical gradient via horizontal bands
    let topCol = 0x7dd3fc;
    let midCol = 0xbae6fd;
    let botCol = 0xe0f2fe;
    let cloudBackCol = 0xf8fafc;
    let cloudFrontCol = 0xffffff;
    let cloudSpeedMul = 1;
    let cloudScaleMul = 1;

    if (weather === 'snow') {
      topCol = 0x7c93ad;
      midCol = 0xb4c6da;
      botCol = 0xe2ecf5;
      cloudBackCol = 0xdbe7f3;
      cloudFrontCol = 0xf8fafc;
      cloudSpeedMul = 1.65;
      cloudScaleMul = 1.2;
    } else if (weather === 'blizzard') {
      topCol = 0x475569;
      midCol = 0x829ab1;
      botCol = 0xcbd5e1;
      cloudBackCol = 0x94a3b8;
      cloudFrontCol = 0xe2e8f0;
      cloudSpeedMul = 4.6 + this.gustIntensity * 2.2;
      cloudScaleMul = 1.4;
    } else if (weather === 'cloudy') {
      if (isApproachingStorm && dType === 'typhoon') {
        topCol = 0x475569;
        midCol = 0x7c8ea3;
        botCol = 0xb8c7d9;
        cloudBackCol = 0x64748b;
        cloudFrontCol = 0xcbd5e1;
        cloudSpeedMul = 2.4;
        cloudScaleMul = 1.2;
      } else if (isApproachingStorm) {
        topCol = 0x64748b;
        midCol = 0x94a3b8;
        botCol = 0xcbd5e1;
        cloudBackCol = 0x94a3b8;
        cloudFrontCol = 0xe2e8f0;
        cloudSpeedMul = 1.75;
        cloudScaleMul = 1.15;
      } else {
        topCol = 0x94a3b8;
        midCol = 0xcbd5e1;
        botCol = 0xe2e8f0;
        cloudBackCol = 0xe2e8f0;
        cloudFrontCol = 0xf1f5f9;
        cloudSpeedMul = 1.4;
      }
    } else if (weather === 'rain') {
      topCol = 0x334155;
      midCol = 0x52657c;
      botCol = 0x8296ad;
      cloudBackCol = 0x475569;
      cloudFrontCol = 0x94a3b8;
      cloudSpeedMul = 2.5;
      cloudScaleMul = 1.28;
    } else if (weather === 'heavy_rain') {
      topCol = 0x1e293b;
      midCol = 0x334155;
      botCol = 0x5b6e84;
      cloudBackCol = 0x334155;
      cloudFrontCol = 0x64748b;
      cloudSpeedMul = 3.6;
      cloudScaleMul = 1.38;
    } else if (weather === 'typhoon_storm') {
      topCol = 0x0f172a;
      midCol = 0x1e293b;
      botCol = 0x3b4d63;
      cloudBackCol = 0x1e293b;
      cloudFrontCol = 0x475569;
      cloudSpeedMul = 6.2 + this.gustIntensity * 2.8;
      cloudScaleMul = 1.48;
    } else if (weather === 'aftermath') {
      if (isSnowScenario) {
        topCol = 0x60a5fa;
        midCol = 0xc7e2fc;
        botCol = 0xf1f5f9;
        cloudBackCol = 0xe0f2fe;
        cloudFrontCol = 0xffffff;
        cloudSpeedMul = 0.85;
      } else {
        topCol = 0x60a5fa;
        midCol = 0xbfdbfe;
        botCol = 0xfef3c7;
        cloudBackCol = 0xfef9c3;
        cloudFrontCol = 0xfffbeb;
        cloudSpeedMul = 0.9;
      }
    }

    g.fillGradientStyle(topCol, topCol, midCol, midCol, 1);
    g.fillRect(0, 0, w, h * 0.55);
    g.fillGradientStyle(midCol, midCol, botCol, botCol, 1);
    g.fillRect(0, h * 0.55, w, h * 0.46);

    // Subtle dark storm-cloud canopy at top edge during rain/storms
    if (isStormy || isApproachingStorm) {
      const canopyAlpha =
        weather === 'typhoon_storm'
          ? 0.42
          : weather === 'heavy_rain'
            ? 0.34
            : weather === 'rain'
              ? 0.24
              : 0.16;
      g.fillGradientStyle(0x0f172a, 0x0f172a, 0x1e293b, 0x1e293b, canopyAlpha, canopyAlpha, 0, 0);
      g.fillRect(0, 0, w, h * 0.34);
    }

    // Two-layer drifting clouds (storms blow right-to-left to match wind & diagonal rain)
    const dir = isStormy || (isApproachingStorm && dType === 'typhoon') ? -1 : 1;
    for (const c of this.skyClouds) {
      c.x += dir * c.speed * cloudSpeedMul * dpr * dt;
      const cw = c.w * cloudScaleMul * dpr;
      const ch = c.h * cloudScaleMul * dpr;
      if (dir > 0 && c.x - cw > w + 50 * dpr) {
        c.x = -cw - 50 * dpr;
        c.y = (c.layer === 0 ? 0.03 + Math.random() * 0.22 : 0.1 + Math.random() * 0.28) * h;
      } else if (dir < 0 && c.x + cw < -50 * dpr) {
        c.x = w + cw + 50 * dpr;
        c.y = (c.layer === 0 ? 0.03 + Math.random() * 0.22 : 0.1 + Math.random() * 0.28) * h;
      }

      const col = c.layer === 0 ? cloudBackCol : cloudFrontCol;
      const alpha = isStormy ? Math.min(0.88, c.alpha * 1.15) : c.alpha;
      g.fillStyle(col, alpha);
      g.fillEllipse(c.x, c.y, cw, ch);
      g.fillEllipse(c.x - cw * 0.28, c.y + ch * 0.12, cw * 0.68, ch * 0.8);
      g.fillEllipse(c.x + cw * 0.28, c.y + ch * 0.14, cw * 0.64, ch * 0.74);

      // Darker cloud underbelly during rain/storms for clear miniature-diorama depth
      if ((isStormy || isApproachingStorm) && c.layer === 1) {
        g.fillStyle(0x0f172a, weather === 'typhoon_storm' ? 0.28 : 0.18);
        g.fillEllipse(c.x, c.y + ch * 0.24, cw * 0.86, ch * 0.42);
      }
    }
  }

  private drawBaseTownTerrain(): void {
    const g = this.terrainGfx;
    g.clear();

    const n = TOWN_GRID_SIZE;
    const topPt = this.gridToIso(-0.5, -0.5);
    const rightPt = this.gridToIso(n - 0.5, -0.5);
    const bottomPt = this.gridToIso(n - 0.5, n - 0.5);
    const leftPt = this.gridToIso(-0.5, n - 0.5);
    const plinthDepth = 36;

    // Soft ground drop shadow beneath diorama plinth
    g.fillStyle(0x0f172a, 0.16);
    g.beginPath();
    g.moveTo(leftPt.x, leftPt.y + plinthDepth + 10);
    g.lineTo(bottomPt.x, bottomPt.y + plinthDepth + 18);
    g.lineTo(rightPt.x, rightPt.y + plinthDepth + 10);
    g.lineTo(topPt.x, topPt.y + plinthDepth + 10);
    g.closePath();
    g.fillPath();

    // Left soil wall
    g.fillStyle(0x9c7248, 1);
    g.beginPath();
    g.moveTo(leftPt.x, leftPt.y);
    g.lineTo(bottomPt.x, bottomPt.y);
    g.lineTo(bottomPt.x, bottomPt.y + plinthDepth);
    g.lineTo(leftPt.x, leftPt.y + plinthDepth);
    g.closePath();
    g.fillPath();

    // Right darker soil wall
    g.fillStyle(0x7c5835, 1);
    g.beginPath();
    g.moveTo(bottomPt.x, bottomPt.y);
    g.lineTo(rightPt.x, rightPt.y);
    g.lineTo(rightPt.x, rightPt.y + plinthDepth);
    g.lineTo(bottomPt.x, bottomPt.y + plinthDepth);
    g.closePath();
    g.fillPath();

    // Base grass board
    g.fillStyle(0x9be07a, 1);
    g.beginPath();
    g.moveTo(topPt.x, topPt.y);
    g.lineTo(rightPt.x, rightPt.y);
    g.lineTo(bottomPt.x, bottomPt.y);
    g.lineTo(leftPt.x, leftPt.y);
    g.closePath();
    g.fillPath();

    // Individual grass tiles
    for (let gy = 0; gy < n; gy++) {
      for (let gx = 0; gx < n; gx++) {
        const isHighland = gy <= 2;
        const baseColor = isHighland
          ? (gx + gy) % 2 === 0
            ? 0x9ce27b
            : 0x93da73
          : (gx + gy) % 2 === 0
            ? 0xa7e686
            : 0x9ede7d;
        this.drawIsoDiamond(g, gx, gy, baseColor, 1, 0x89cc69, 1);
      }
    }

    // Roads
    const roadTiles: [number, number][] = [];
    for (let gy = 0; gy < n; gy++) roadTiles.push([3, gy]);
    for (let gx = 0; gx < n; gx++) roadTiles.push([gx, 3]);
    roadTiles.push([2, 1], [3, 1], [4, 1], [5, 1], [5, 2], [2, 5], [4, 5]);

    for (const [gx, gy] of roadTiles) {
      if (gy === 5 && gx !== 3) continue;
      this.drawIsoDiamond(g, gx, gy, 0xd4dae2, 1, 0xb8c2ce, 1.5);
      const c = this.gridToIso(gx, gy);
      const hw = TILE_W * 0.36;
      const hh = TILE_H * 0.36;
      g.fillStyle(0x768394, 1);
      g.beginPath();
      g.moveTo(c.x, c.y - hh);
      g.lineTo(c.x + hw, c.y);
      g.lineTo(c.x, c.y + hh);
      g.lineTo(c.x - hw, c.y);
      g.closePath();
      g.fillPath();

      // Subtle white dashed center road markings
      g.lineStyle(1.6, 0xf8fafc, 0.55);
      if (gx === 3 && gy !== 3 && gy !== 1) {
        g.beginPath();
        g.moveTo(c.x + 8, c.y - 4.8);
        g.lineTo(c.x - 8, c.y + 4.8);
        g.strokePath();
      } else if ((gy === 3 || gy === 1) && gx !== 3) {
        g.beginPath();
        g.moveTo(c.x - 8, c.y - 4.8);
        g.lineTo(c.x + 8, c.y + 4.8);
        g.strokePath();
      }
    }
  }

  private createBuildingsAndLabels(): void {
    const sorted = [...FACILITIES].sort((a, b) => a.gx + a.gy - (b.gx + b.gy));

    // Pass 1: Building sprites in isometric depth order
    for (const f of sorted) {
      const pos = this.gridToIso(f.gx, f.gy);
      if (f.spriteKey && this.textures.exists(f.spriteKey)) {
        const bx = pos.x;
        const by = pos.y + TILE_H * 0.42;
        const img = this.add.image(bx, by, f.spriteKey);
        img.setOrigin(0.5, 0.96);
        const scale = (TILE_W * 1.24) / 320;
        img.setScale(scale);
        this.worldContainer.add(img);
        this.buildingSprites.set(f.id, img);
        this.buildingBasePos.set(f.id, { x: bx, y: by });
      }
    }

    // Animated residents and vehicles render cleanly above terrain/buildings and below labels
    this.worldContainer.add(this.entityGfx);

    // Pass 2: Crisp, high-resolution facility labels
    for (const f of sorted) {
      const pos = this.gridToIso(f.gx, f.gy);
      const labelY = f.id === 'river' ? pos.y + 10 : pos.y + TILE_H * 0.4;
      const label = this.add.text(pos.x, labelY, f.shortName, {
        fontFamily: 'VarelaRound, Hiragino Maru Gothic ProN, Yu Gothic, sans-serif',
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#0f172a',
        backgroundColor: 'rgba(255,255,255,0.92)',
        padding: { x: 6, y: 3 },
        resolution: 2,
      });
      label.setOrigin(0.5, 0.5);
      this.worldContainer.add(label);
      this.labelTexts.set(`fac_${f.id}`, label);
    }

    // Pass 3: Crisp persistent status badges (only for active fire / open shelter / blocked road)
    for (const f of sorted) {
      const pos = this.gridToIso(f.gx, f.gy);
      const badgeY = f.id === 'river' ? pos.y - 24 : pos.y - TILE_H * 0.88;
      const badge = this.add.text(pos.x, badgeY, '', {
        fontFamily: 'VarelaRound, Hiragino Maru Gothic ProN, Yu Gothic, sans-serif',
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#ffffff',
        backgroundColor: '#16a34a',
        padding: { x: 8, y: 3 },
        resolution: 2,
      });
      badge.setOrigin(0.5, 0.5);
      badge.setVisible(false);
      this.worldContainer.add(badge);
      this.badgeTexts.set(`fac_${f.id}`, badge);
    }

    for (const r of ROADS) {
      const pos = this.gridToIso(r.gx, r.gy);
      const badge = this.add.text(pos.x, pos.y - 16, '', {
        fontFamily: 'VarelaRound, Hiragino Maru Gothic ProN, Yu Gothic, sans-serif',
        fontSize: '17px',
        fontStyle: 'bold',
        color: '#ffffff',
        backgroundColor: '#dc2626',
        padding: { x: 7, y: 3 },
        resolution: 2,
      });
      badge.setOrigin(0.5, 0.5);
      badge.setVisible(false);
      this.worldContainer.add(badge);
      this.badgeTexts.set(`road_${r.id}`, badge);
    }
  }

  private spawnFloatingPopup(gx: number, gy: number, text: string, bgColor: string): void {
    const pos = this.gridToIso(gx, gy);
    const popup = this.add.text(pos.x, pos.y - 54, text, {
      fontFamily: 'VarelaRound, Hiragino Maru Gothic ProN, Yu Gothic, sans-serif',
      fontSize: '20px',
      fontStyle: 'bold',
      color: '#ffffff',
      backgroundColor: bgColor,
      padding: { x: 10, y: 5 },
      resolution: 2,
    });
    popup.setOrigin(0.5, 0.5);
    const labelScale = this.computeLabelScale();
    popup.setScale(labelScale * 1.05);
    this.worldContainer.add(popup);
    this.floatingPopups.push({
      text: popup,
      vy: -38,
      life: 1.5,
      maxLife: 1.5,
    });
  }

  private spawnSpeechBubble(
    gx: number,
    gy: number,
    text: string,
    tone: 'warm' | 'info' | 'alert' | 'cold' = 'warm',
    offsetX = 0,
    offsetY = -44,
  ): void {
    // Keep at most 4 simultaneous speech bubbles so the town stays uncluttered
    while (this.speechBubbles.length >= 4) {
      const oldest = this.speechBubbles.shift();
      oldest?.text.destroy();
    }

    const pos = this.gridToIso(gx, gy);
    const bgMap = {
      warm: '#f0fdf4',
      info: '#eff6ff',
      alert: '#fef2f2',
      cold: '#e0f2fe',
    };
    const colMap = {
      warm: '#166534',
      info: '#1e3a8a',
      alert: '#991b1b',
      cold: '#075985',
    };

    const bx = pos.x + offsetX;
    const by = pos.y + offsetY;
    const bubble = this.add.text(bx, by, `💬 ${text}`, {
      fontFamily: 'VarelaRound, Hiragino Maru Gothic ProN, Yu Gothic, sans-serif',
      fontSize: '16px',
      fontStyle: 'bold',
      color: colMap[tone],
      backgroundColor: bgMap[tone],
      padding: { x: 8, y: 4 },
      resolution: 2,
    });
    bubble.setOrigin(0.5, 1);
    bubble.setScale(this.computeLabelScale() * 0.96);
    this.worldContainer.add(bubble);
    this.speechBubbles.push({
      text: bubble,
      baseX: bx,
      baseY: by,
      life: 3.1,
      maxLife: 3.1,
      phase: Math.random() * Math.PI * 2,
    });
  }

  private triggerQuakeEffects(): void {
    this.cameras.main.shake(720, 0.013);
    this.quakeWobble = 1.0;

    // Spawn dust puffs around cracked road & buildings
    const dustSpots: [number, number][] = [
      [3, 4],
      [1, 2],
      [2, 4],
      [4, 2],
    ];
    for (const [gx, gy] of dustSpots) {
      const pos = this.gridToIso(gx, gy);
      this.animator.spawnBurst('dust', pos.x, pos.y, 6, [0xd6d3d1, 0xa8a29e, 0xfef3c7]);
    }
  }

  private handleEventStarted(ev: GameEventDef): void {
    this.markerPopTimer = ev.isSuddenEvent ? 0.62 : 0.42;
    const coords = this.getTargetCoords(ev.focusTarget);
    if (coords && coords.isFacility) {
      this.buildingBounce.set(coords.id as FacilityId, ev.isSuddenEvent ? 1.35 : 1.0);
    }

    // Dramatic screen shake, flash, and spark burst when a sudden emergency event strikes
    if (ev.isSuddenEvent) {
      this.cameras.main.shake(420, 0.0095);
      this.suddenFlashTimer = 0.78;
      this.suddenShockwaveTimer = 1.0;
      if (coords) {
        const pos = this.gridToIso(coords.gx, coords.gy);
        this.animator.spawnBurst('sparkle', pos.x, pos.y - 24, 14, [0xef4444, 0xfacc15, 0xf97316, 0xffffff]);
      }
    }

    // Visual response & contextual resident reaction bubbles when an incident begins
    const eff = ev.onStart?.effectKey ?? '';
    if (eff === 'shop_fire') {
      const pos = this.gridToIso(2, 4);
      this.animator.spawnBurst('dust', pos.x, pos.y - 16, 8, [0xef4444, 0xf97316, 0x475569]);
      this.spawnSpeechBubble(2, 4, '🔥 火事だ！', 'alert', 22, -46);
    } else if (eff === 'ls_slope_anomaly' || eff === 'ls_road_mudslide') {
      const pos = this.gridToIso(1, 0);
      this.animator.spawnBurst('pebble', pos.x, pos.y, 10, [0x92400e, 0xb45309, 0x78716c]);
      this.spawnSpeechBubble(1, 2, '⛰️ 山がこわい！', 'alert', 16, -42);
    } else if (eff === 'sn_cold_needs_help' || eff === 'sudden_snow_blackout_north') {
      if (coords) {
        this.spawnSpeechBubble(coords.gx, coords.gy, '🥶 寒そう…助けて！', 'cold', 18, -46);
      }
    } else if (eff === 'sn_station_alert' || eff === 'sudden_snow_strand_road') {
      if (coords) {
        this.spawnSpeechBubble(coords.gx, coords.gy, '❄️ 動けないよ…', 'cold', 18, -44);
      }
    } else if (eff === 'sudden_snow_roof_load') {
      this.spawnSpeechBubble(2, 4, '❄️ 雪が落ちそう！', 'cold', 18, -44);
    } else if (eff.includes('needs_help') || eff.includes('_help')) {
      if (coords) {
        this.spawnSpeechBubble(coords.gx, coords.gy, '🆘 助けて！', 'alert', 18, -44);
      }
    } else if (eff.includes('blackout')) {
      if (coords) {
        this.spawnSpeechBubble(coords.gx, coords.gy, '⚡ 暗くて不安…', 'alert', 18, -44);
      }
    }
  }

  private handleChoiceFeedback(ev: GameEventDef, choice: EventChoiceDef): void {
    const coords = this.getTargetCoords(ev.focusTarget);
    if (!coords) return;

    const pos = this.gridToIso(coords.gx, coords.gy);
    if (coords.isFacility) {
      this.buildingBounce.set(coords.id as FacilityId, 1.0);
    }

    // Sparkle or warning particle burst
    if (choice.quality === 'risky') {
      this.animator.spawnBurst('dust', pos.x, pos.y - 24, 9, [0xf59e0b, 0xfde68a, 0xd97706]);
    } else {
      this.animator.spawnBurst('sparkle', pos.x, pos.y - 28, 14, [0xfacc15, 0x4ade80, 0x38bdf8, 0xffffff]);
    }

    // Dispatch matching emergency vehicle & contextual Japanese popup
    const key = choice.effectKey;
    const targetRoad: GridCoord = coords.isFacility
      ? getFacilityRoadAccess(coords.id as FacilityId)
      : getRoadCoord(coords.id as Parameters<typeof getRoadCoord>[0]);

    let popupText = choice.quality === 'risky' ? '⚠️ 注意して対応' : '✨ 対策完了！';
    let popupColor = choice.quality === 'risky' ? '#d97706' : '#16a34a';

    if (key.includes('extinguish') || key.includes('fire')) {
      this.animator.dispatchEmergencyVehicle('fire_truck', 'fire_station', targetRoad, {
        waterSpray: true,
        holdSeconds: 4.2,
      });
      popupText = '🚒 消防車が出動！';
      popupColor = '#dc2626';
    } else if (key.includes('assist') || key.includes('medical') || key.includes('supply_and_medical')) {
      this.animator.dispatchEmergencyVehicle('ambulance', 'hospital', targetRoad, {
        holdSeconds: 3.5,
      });
      popupText = '🚑 支援チーム出動！';
      popupColor = '#0284c7';
    } else if (key.includes('block_') || key.includes('cordon') || key.includes('rescue_road')) {
      this.animator.dispatchEmergencyVehicle('patrol_van', 'command_center', targetRoad, {
        holdSeconds: 3.2,
      });
      popupText = '🚧 安全確保・通行止め！';
      popupColor = '#ea580c';
    } else if (key.includes('stock') || key.includes('resupply') || key.includes('supply') || key.includes('supplies')) {
      this.animator.dispatchEmergencyVehicle('patrol_van', 'warehouse', targetRoad, {
        holdSeconds: 3.2,
      });
      popupText = '📦 防災物資を補充！';
      popupColor = '#0284c7';
    } else if (key.includes('restore_power') || key.includes('restore_heat') || key.includes('recovery')) {
      this.animator.dispatchEmergencyVehicle('patrol_van', 'command_center', targetRoad, {
        holdSeconds: 3.4,
      });
      popupText = '⚡ 安全確認・復旧！';
      popupColor = '#16a34a';
    } else if (key.includes('shelter') || key.includes('evac')) {
      this.animator.dispatchEmergencyVehicle('patrol_van', 'command_center', targetRoad, {
        holdSeconds: 2.8,
      });
      popupText = '🟢 避難誘導を開始！';
      popupColor = '#16a34a';
    } else if (key.includes('hazard') || key.includes('map_gear')) {
      popupText = '🗺️ ハザードマップ確認！';
      popupColor = '#0284c7';
    }

    this.spawnFloatingPopup(coords.gx, coords.gy, popupText, popupColor);

    // Contextual resident / shelter speech-bubble reaction
    const isSnow = this.engine.scenario.disasterType === 'snow';
    if (choice.quality === 'risky') {
      this.spawnSpeechBubble(
        coords.gx,
        coords.gy,
        isSnow ? '🥶 寒くて不安…' : '😰 大丈夫かな…',
        isSnow ? 'cold' : 'alert',
        26,
        -26,
      );
    } else if (ev.phase === 1) {
      this.spawnSpeechBubble(coords.gx, coords.gy, '👍 そなえOK！', 'info', 24, -26);
    } else if (key.includes('supply') || key.includes('resupply') || key.includes('restore_heat')) {
      const sh = FACILITIES.find((f) => f.id === 'shelter');
      if (sh) {
        this.spawnSpeechBubble(sh.gx, sh.gy, isSnow ? '🧣 あったかい！ありがとう！' : '🙏 ありがとう！安心！', 'warm', 0, -48);
      }
    } else if (key.includes('assist') || key.includes('evac') || key.includes('shelter') || key.includes('rescue')) {
      this.spawnSpeechBubble(coords.gx, coords.gy, '🚶 避難します！', 'info', 24, -26);
    } else if (key.includes('recovery')) {
      const sh = FACILITIES.find((f) => f.id === 'shelter');
      if (sh) {
        this.spawnSpeechBubble(sh.gx, sh.gy, '😊 安心して帰れる！', 'warm', 0, -48);
      }
    } else {
      this.spawnSpeechBubble(coords.gx, coords.gy, '😌 安心した！', 'warm', 24, -26);
    }
  }

  private handleResidentSheltered(r: ResidentGroup): void {
    const shelterFac = FACILITIES.find((f) => f.id === r.targetShelter);
    if (!shelterFac) return;
    const pos = this.gridToIso(shelterFac.gx, shelterFac.gy);
    this.buildingBounce.set(r.targetShelter, 0.85);
    this.animator.spawnBurst('sparkle', pos.x, pos.y - 26, 10, [0x4ade80, 0xfacc15, 0xffffff]);
    this.spawnFloatingPopup(shelterFac.gx, shelterFac.gy, '🟢 避難所に到着！', '#16a34a');
    const isSnow = this.engine.scenario.disasterType === 'snow';
    this.spawnSpeechBubble(
      shelterFac.gx,
      shelterFac.gy,
      isSnow ? '🧣 あったかい！ありがとう！' : '😊 安心！ありがとう！',
      'warm',
      20,
      -52,
    );
  }

  private drawRiverAndBridge(): void {
    const g = this.riverGfx;
    g.clear();

    const isSnowScenario =
      this.engine.screen === 'playing' && this.engine.scenario.disasterType === 'snow';
    const riverLvl = this.displayedRiverLevel;
    const waterColor = isSnowScenario
      ? 0x60a5fa
      : riverLvl >= 78
        ? 0x1d4ed8
        : riverLvl >= 56
          ? 0x2563eb
          : 0x38bdf8;
    const bankColor = isSnowScenario ? 0xe2eef8 : riverLvl >= 78 ? 0x60a5fa : 0xb4c6a6;

    const bTL = this.gridToIso(-0.5, 4.5);
    const bTR = this.gridToIso(TOWN_GRID_SIZE - 0.5, 4.5);
    const bBR = this.gridToIso(TOWN_GRID_SIZE - 0.5, 5.5);
    const bBL = this.gridToIso(-0.5, 5.5);
    g.fillStyle(bankColor, 1);
    g.beginPath();
    g.moveTo(bTL.x, bTL.y);
    g.lineTo(bTR.x, bTR.y);
    g.lineTo(bBR.x, bBR.y);
    g.lineTo(bBL.x, bBL.y);
    g.closePath();
    g.fillPath();

    const surgePulse = riverLvl >= 65 ? Math.sin(this.waterWavePhase * 1.4) * 0.025 : 0;
    const halfBand = 0.28 + (Math.min(100, Math.max(0, riverLvl)) / 100) * 0.22 + surgePulse;
    const wTL = this.gridToIso(-0.5, 5 - halfBand);
    const wTR = this.gridToIso(TOWN_GRID_SIZE - 0.5, 5 - halfBand);
    const wBR = this.gridToIso(TOWN_GRID_SIZE - 0.5, 5 + halfBand);
    const wBL = this.gridToIso(-0.5, 5 + halfBand);
    g.fillStyle(waterColor, 0.95);
    g.beginPath();
    g.moveTo(wTL.x, wTL.y);
    g.lineTo(wTR.x, wTR.y);
    g.lineTo(wBR.x, wBR.y);
    g.lineTo(wBL.x, wBL.y);
    g.closePath();
    g.fillPath();

    // Flowing water current streaks moving continuously downstream along gx
    const flowOffset = (this.waterWavePhase * 0.45) % 1;
    for (let i = 0; i < TOWN_GRID_SIZE; i++) {
      const gxPos = ((i + flowOffset) % TOWN_GRID_SIZE) - 0.2;
      const lane = i % 2 === 0 ? -0.14 : 0.14;
      const c = this.gridToIso(gxPos, 5 + lane);
      const bob = Math.sin(this.waterWavePhase * 1.8 + i) * 2.5;
      g.lineStyle(2.4, 0xe0f2fe, riverLvl >= 65 ? 0.8 : 0.6);
      g.beginPath();
      g.moveTo(c.x - 16, c.y - 8 + bob);
      g.lineTo(c.x + 14, c.y + 7 + bob);
      g.strokePath();
    }

    // Bridge over river (aligned with isometric road & river tiles)
    const bc = this.gridToIso(3, 5);
    const bridgeFlooded = this.engine.roads.road_river_bridge?.flooded;
    const bridgeIcy = this.engine.roads.road_river_bridge?.icy;
    const brTL = this.gridToIso(2.68, 4.44);
    const brTR = this.gridToIso(3.32, 4.44);
    const brBR = this.gridToIso(3.32, 5.56);
    const brBL = this.gridToIso(2.68, 5.56);
    g.fillStyle(bridgeFlooded ? 0x60a5fa : bridgeIcy ? 0xbae6fd : isSnowScenario ? 0xf1f5f9 : 0xe2e8f0, 1);
    g.lineStyle(2.5, bridgeFlooded ? 0x1d4ed8 : bridgeIcy ? 0x0284c7 : 0x64748b, 1);
    g.beginPath();
    g.moveTo(brTL.x, brTL.y);
    g.lineTo(brTR.x, brTR.y);
    g.lineTo(brBR.x, brBR.y);
    g.lineTo(brBL.x, brBL.y);
    g.closePath();
    g.fillPath();
    g.strokePath();

    // Water splash foam around bridge when river is high
    if (riverLvl >= 60) {
      const foam = 0.5 + 0.5 * Math.sin(this.waterWavePhase * 3.5);
      g.lineStyle(2.2, 0xffffff, 0.75 * foam);
      g.strokeEllipse(bc.x - 24, bc.y - 8, 16 + foam * 8, 8 + foam * 4);
      g.strokeEllipse(bc.x + 28, bc.y + 8, 14 + foam * 8, 7 + foam * 4);
    }
  }

  private getTargetCoords(
    target: TargetSelection,
  ): { gx: number; gy: number; isFacility: boolean; id: string } | null {
    if (!target) return null;
    if (target.kind === 'facility') {
      const f = FACILITIES.find((item) => item.id === target.id);
      return f ? { gx: f.gx, gy: f.gy, isFacility: true, id: f.id } : null;
    }
    const r = ROADS.find((item) => item.id === target.id);
    return r ? { gx: r.gx, gy: r.gy, isFacility: false, id: r.id } : null;
  }

  private refreshDynamicVisuals(): void {
    if (!this.overlayGfx) return;
    const g = this.overlayGfx;
    g.clear();

    const focus = this.engine.getActiveFocusTarget();
    const isSnowScenario =
      this.engine.screen === 'playing' && this.engine.scenario.disasterType === 'snow';

    // 0. Snowy ground & frost snowdrifts across the town during Heavy Snow scenario
    if (isSnowScenario) {
      const snowDepthAlpha =
        this.engine.weather === 'blizzard' ? 0.58 : this.engine.phase === 3 ? 0.46 : 0.34;
      for (let gy = 0; gy < TOWN_GRID_SIZE; gy++) {
        for (let gx = 0; gx < TOWN_GRID_SIZE; gx++) {
          if (gy === 5) continue;
          const isRoad = gx === 3 || gy === 3 || (gy === 1 && gx >= 2 && gx <= 5) || (gx === 5 && gy === 2);
          const col = isRoad ? 0xe0f2fe : 0xf8fafc;
          const a = isRoad ? snowDepthAlpha * 0.62 : snowDepthAlpha;
          this.drawIsoDiamond(g, gx, gy, col, a, 0xe2e8f0, 0.8);
          if (!isRoad && (gx + gy) % 2 === 0) {
            const c = this.gridToIso(gx, gy);
            g.fillStyle(0xffffff, Math.min(0.82, snowDepthAlpha + 0.18));
            g.fillEllipse(c.x - 16, c.y + 8, 28, 11);
            g.fillEllipse(c.x + 18, c.y - 6, 22, 9);
          }
        }
      }
    }

    // 1. Detailed Hazard Map & Risk Prediction Overlay (toggled in Phase 1 or when revealed)
    const showHazardOverlay =
      this.engine.screen === 'playing' &&
      (this.engine.hazardOverlayOpen || (this.engine.hazardMapRevealed && this.engine.phase === 1));
    if (showHazardOverlay) {
      const dType = this.engine.scenario.disasterType;
      const profile = HAZARD_MAP_PROFILES[dType];
      if (profile) {
        // Highlight safe / shelter zones in crisp green
        for (const safeId of profile.safeFacilities) {
          const sf = FACILITIES.find((f) => f.id === safeId);
          if (sf) {
            this.drawIsoDiamond(g, sf.gx, sf.gy, 0x22c55e, 0.28, 0x15803d, 2.8);
          }
        }
        // Highlight risk zones (high / medium), softening to green-tinted when mitigated by Phase 1 prep
        for (const item of profile.items) {
          const mitigated = Boolean(
            item.mitigationPrepFlag && this.engine.prepFlags.has(item.mitigationPrepFlag),
          );
          const coords = this.getTargetCoords({ kind: item.targetKind, id: item.targetId } as TargetSelection);
          if (!coords) continue;
          const fill = mitigated
            ? 0x4ade80
            : item.risk === 'high'
              ? profile.highColorHex
              : profile.mediumColorHex;
          const stroke = mitigated
            ? 0x15803d
            : item.risk === 'high'
              ? profile.highStrokeHex
              : profile.mediumStrokeHex;
          const alpha = mitigated ? 0.28 : item.risk === 'high' ? 0.38 : 0.28;
          this.drawIsoDiamond(g, coords.gx, coords.gy, fill, alpha, stroke, item.risk === 'high' ? 3.2 : 2.4);
        }
      }
    }

    // 2. Road states
    for (const r of ROADS) {
      const st = this.engine.roads[r.id];
      if (!st) continue;
      if (st.checkedRoute) {
        this.drawIsoDiamond(g, r.gx, r.gy, 0x22c55e, 0.28, 0x15803d, 2.5);
      }
      if (st.flooded) {
        this.drawIsoDiamond(g, r.gx, r.gy, 0x2563eb, 0.55, 0x93c5fd, 3);
      }
      if (st.snowBlocked) {
        this.drawIsoDiamond(g, r.gx, r.gy, 0xe0f2fe, 0.72, 0x0284c7, 3);
      } else if (st.icy) {
        this.drawIsoDiamond(g, r.gx, r.gy, 0x38bdf8, 0.48, 0xe0f2fe, 3);
      }
      if (st.debrisBlocked) {
        this.drawIsoDiamond(g, r.gx, r.gy, 0xb45309, 0.48, 0xfde68a, 3);
      }
      if (st.cracked) {
        this.drawIsoDiamond(g, r.gx, r.gy, 0xf59e0b, 0.42, 0xb45309, 3);
      }
      if (st.blocked) {
        const c = this.gridToIso(r.gx, r.gy);
        g.fillStyle(0xdc2626, 0.95);
        g.fillRoundedRect(c.x - 24, c.y - 8, 48, 14, 4);
        g.lineStyle(2, 0xfef08a, 1);
        g.strokeRoundedRect(c.x - 24, c.y - 8, 48, 14, 4);
      }

      const isFocused = focus?.kind === 'road' && focus.id === r.id;
      const rBadge = this.badgeTexts.get(`road_${r.id}`);
      if (rBadge) {
        if (this.engine.screen !== 'playing' || isFocused) {
          rBadge.setVisible(false);
        } else if (st.blocked) {
          rBadge.setText('⛔ 通行止め');
          rBadge.setBackgroundColor('#dc2626');
          rBadge.setVisible(true);
        } else if (st.flooded) {
          rBadge.setText('🌊 冠水');
          rBadge.setBackgroundColor('#1d4ed8');
          rBadge.setVisible(true);
        } else if (st.snowBlocked) {
          rBadge.setText('❄️ 立ち往生');
          rBadge.setBackgroundColor('#0369a1');
          rBadge.setVisible(true);
        } else if (st.icy) {
          rBadge.setText('🧊 凍結危険');
          rBadge.setBackgroundColor('#0284c7');
          rBadge.setVisible(true);
        } else if (st.debrisBlocked) {
          rBadge.setText('🪵 倒木・土砂');
          rBadge.setBackgroundColor('#b45309');
          rBadge.setVisible(true);
        } else if (st.cracked) {
          rBadge.setText('⚠️ ひび割れ');
          rBadge.setBackgroundColor('#d97706');
          rBadge.setVisible(true);
        } else {
          rBadge.setVisible(false);
        }
      }
    }

    // 3. Minimal persistent facility badges & visual tints
    for (const f of FACILITIES) {
      const fst = this.engine.facilities[f.id];
      const badge = this.badgeTexts.get(`fac_${f.id}`);
      const sprite = this.buildingSprites.get(f.id);
      const label = this.labelTexts.get(`fac_${f.id}`);
      const isFocused =
        this.engine.screen === 'playing' && focus?.kind === 'facility' && focus.id === f.id;

      if (sprite) {
        if (fst?.powerOutage) {
          sprite.setTint(0x7c8aa0);
        } else if (fst?.slopeWarning) {
          sprite.setTint(0xfdba74);
        } else if (fst?.heavySnowRoof) {
          sprite.setTint(0xdbeafe);
        } else if (isSnowScenario) {
          sprite.setTint(0xedf6ff);
        } else {
          sprite.clearTint();
        }
      }
      if (label) {
        label.setAlpha(this.engine.screen === 'playing' && focus && !isFocused ? 0.78 : 1);
      }

      if (fst?.slopeWarning) {
        this.drawIsoDiamond(g, f.gx, f.gy, 0xea580c, 0.36, 0xfef08a, 3);
      }

      if (!fst || !badge) continue;
      if (this.engine.screen !== 'playing' || isFocused) {
        badge.setVisible(false);
        continue;
      }

      if (fst.fireActive) {
        badge.setText('🔥 火災');
        badge.setBackgroundColor('#dc2626');
        badge.setVisible(true);
      } else if (fst.powerOutage) {
        badge.setText('⚡ 停電');
        badge.setBackgroundColor('#475569');
        badge.setVisible(true);
      } else if (fst.heavySnowRoof) {
        badge.setText('❄️ 落雪注意');
        badge.setBackgroundColor('#0284c7');
        badge.setVisible(true);
      } else if (fst.slopeWarning) {
        badge.setText('⛰️ 土砂警戒');
        badge.setBackgroundColor('#c2410c');
        badge.setVisible(true);
      } else if (fst.windDebris) {
        badge.setText('🌪️ 飛散被害');
        badge.setBackgroundColor('#0e7490');
        badge.setVisible(true);
      } else if (fst.shelterOpen) {
        badge.setText('🟢 避難所');
        badge.setBackgroundColor('#16a34a');
        badge.setVisible(true);
      } else {
        badge.setVisible(false);
      }
    }

    // 4. Single active event floating marker
    const ev = this.engine.pendingFeedback?.event ?? this.engine.getCurrentEvent();
    if (this.engine.screen === 'playing' && ev && focus) {
      const coords = this.getTargetCoords(focus);
      if (coords) {
        const pos = this.gridToIso(coords.gx, coords.gy);
        const markerBg = this.engine.pendingFeedback
          ? '#16a34a'
          : ev.isSuddenEvent
            ? '#dc2626'
            : ev.urgent
              ? '#ea580c'
              : '#0284c7';
        this.activeMarkerText.setText(this.engine.pendingFeedback ? '✓ 対応完了' : ev.markerText);
        this.activeMarkerText.setBackgroundColor(markerBg);
        this.activeMarkerText.setPosition(
          pos.x,
          coords.isFacility && coords.id !== 'river' ? pos.y - TILE_H * 1.02 : pos.y - 28,
        );
        this.activeMarkerText.setVisible(true);
      } else {
        this.activeMarkerText.setVisible(false);
      }
    } else {
      this.activeMarkerText.setVisible(false);
    }

    this.drawEventSpotlight();
  }

  private drawEventSpotlight(): void {
    const g = this.spotlightGfx;
    g.clear();
    if (this.engine.screen !== 'playing') return;

    // Pulsing warning ring on slope when landslide warning is active
    if (this.engine.facilities.hill?.slopeWarning) {
      const hc = this.gridToIso(1, 0);
      const sp = 0.55 + 0.45 * Math.sin(this.pulseTime * 4.5);
      g.lineStyle(3.5, 0xf97316, 0.8 * sp);
      g.strokeEllipse(hc.x, hc.y, TILE_W * 1.15, TILE_H * 1.15);
    }

    const focus = this.engine.getActiveFocusTarget();
    const coords = this.getTargetCoords(focus);
    if (!coords) return;

    const ev = this.engine.pendingFeedback?.event ?? this.engine.getCurrentEvent();
    const isSudden = Boolean(ev?.isSuddenEvent) && !this.engine.pendingFeedback;
    const isUrgent = Boolean(ev?.urgent) && !this.engine.pendingFeedback;
    const fillCol = this.engine.pendingFeedback
      ? 0x22c55e
      : isSudden
        ? 0xdc2626
        : isUrgent
          ? 0xef4444
          : 0x0ea5e9;
    const strokeCol = this.engine.pendingFeedback
      ? 0x15803d
      : isSudden
        ? 0xfacc15
        : isUrgent
          ? 0xfef08a
          : 0x0369a1;

    const pulseSpeed = isSudden ? 9.5 : 5.5;
    const pulse = 0.65 + 0.35 * Math.sin(this.pulseTime * pulseSpeed);
    this.drawIsoDiamond(g, coords.gx, coords.gy, fillCol, (isSudden ? 0.44 : 0.34) * pulse, strokeCol, isSudden ? 5.5 : 4.5);

    // Dual/triple expanding outer rings on the ground
    const c = this.gridToIso(coords.gx, coords.gy);
    const ringCount = isSudden ? 3 : 2;
    const ringRate = isSudden ? 1.55 : 1.05;
    for (let k = 0; k < ringCount; k++) {
      const ringPhase = (this.pulseTime * ringRate + k / ringCount) % 1;
      const rx = TILE_W * 0.52 * (0.9 + ringPhase * (isSudden ? 0.72 : 0.48));
      const ry = TILE_H * 0.52 * (0.9 + ringPhase * (isSudden ? 0.72 : 0.48));
      g.lineStyle(isSudden ? 3.8 : 3, k === 0 && isSudden ? 0xef4444 : strokeCol, (1 - ringPhase) * 0.9);
      g.strokeEllipse(c.x, c.y, rx * 2, ry * 2);
    }

    // Dramatic initial shockwave burst on sudden event trigger
    if (isSudden && this.suddenShockwaveTimer > 0) {
      const progress = 1 - this.suddenShockwaveTimer;
      const sx = TILE_W * (0.65 + progress * 1.35);
      const sy = TILE_H * (0.65 + progress * 1.35);
      g.lineStyle(6 * (1 - progress) + 1.5, 0xfef08a, (1 - progress) * 0.95);
      g.strokeEllipse(c.x, c.y, sx * 2, sy * 2);
    }
  }

  private getResidentPath(fromId: FacilityId, toId: FacilityId): GridCoord[] {
    const key = `${fromId}->${toId}`;
    let path = this.residentPathCache.get(key);
    if (!path) {
      path = buildFacilityPath(fromId, toId);
      this.residentPathCache.set(key, path);
    }
    return path;
  }

  private drawEntitiesAndResidents(): void {
    const g = this.entityGfx;
    g.clear();

    const gridToIso = (gx: number, gy: number) => this.gridToIso(gx, gy);

    // 1. Ambient strolling townspeople (always alive, even on title screen!)
    this.animator.drawAmbientWalkers(g, gridToIso, this.pulseTime, this.engine.weather);

    // 2. Town cars & emergency vehicles (fire trucks, ambulances, patrol vans)
    this.animator.drawVehicles(g, gridToIso, this.pulseTime);

    // 3. Simulation resident groups (evacuating along roads, waving for help, or sheltered)
    if (this.engine.screen !== 'playing') {
      for (const txt of this.residentStatusTexts.values()) {
        txt.setVisible(false);
      }
      return;
    }

    const facMap = new Map<FacilityId, FacilityDef>();
    for (const f of FACILITIES) facMap.set(f.id, f);

    const isSnowScenario = this.engine.scenario.disasterType === 'snow';
    const labelScale = this.computeLabelScale() * 0.84;
    const seenIds = new Set<string>();

    this.engine.residents.forEach((res, idx) => {
      seenIds.add(res.id);
      const home = facMap.get(res.homeFacility);
      const target = facMap.get(res.targetShelter);
      if (!home || !target) return;

      let gx = home.gx;
      let gy = home.gy;
      const isEvacuating = res.status === 'evacuating';
      const needsHelp = res.status === 'needs_help';
      const isSheltered = res.status === 'sheltered' || res.status === 'safe_after';

      if (isEvacuating) {
        const path = this.getResidentPath(res.homeFacility, res.targetShelter);
        const sampled = samplePath(path, res.moveProgress);
        gx = sampled.gx;
        gy = sampled.gy;
      } else if (isSheltered) {
        gx = target.gx;
        gy = target.gy;
      }

      const pos = this.gridToIso(gx, gy);
      const offsetX = (idx % 2 === 0 ? -1 : 1) * 16;
      const offsetY = (idx % 3 - 1) * 6;
      const px = pos.x + offsetX;
      const py = pos.y + 4 + offsetY;

      // Pulsing SOS halo if resident group needs assistance
      if (needsHelp) {
        const sos = 0.5 + 0.5 * Math.sin(this.pulseTime * 8 + idx);
        g.lineStyle(3, 0xef4444, 0.9 * sos);
        g.strokeEllipse(px, py - 2, 26 + sos * 10, 14 + sos * 5);
      }

      const shirtCol = needsHelp
        ? 0xef4444
        : isEvacuating
          ? res.assistanceDispatched
            ? 0x0284c7
            : 0xf59e0b
          : isSheltered
            ? 0x16a34a
            : 0x3b82f6;

      // Draw a lively mini group of 2 characters when evacuating or needing help
      const groupMembers = isEvacuating ? 2 : 1;
      for (let m = 0; m < groupMembers; m++) {
        const mx = px + (m === 0 ? 0 : -11);
        const my = py + (m === 0 ? 0 : 4);
        this.animator.drawMiniPerson(g, mx, my, {
          shirtColor: m === 1 && res.assistanceDispatched ? 0xfacc15 : shirtCol,
          walkPhase: this.pulseTime * (isEvacuating ? 14 : 6) + idx * 1.7 + m * 2.1,
          isMoving: isEvacuating,
          hasHelmet: isEvacuating || needsHelp,
          needsHelp,
          scale: 1.05,
        });
      }

      // Compact, crisp HiDPI status icon bubble above moving or help-needing residents
      let statusBadge = this.residentStatusTexts.get(res.id);
      if (isEvacuating || needsHelp) {
        if (!statusBadge) {
          statusBadge = this.add.text(px, py - 28, '', {
            fontFamily: 'VarelaRound, Hiragino Maru Gothic ProN, Yu Gothic, sans-serif',
            fontSize: '15px',
            fontStyle: 'bold',
            color: '#0f172a',
            backgroundColor: 'rgba(255,255,255,0.95)',
            padding: { x: 6, y: 2 },
            resolution: 2,
          });
          statusBadge.setOrigin(0.5, 1);
          this.worldContainer.add(statusBadge);
          this.residentStatusTexts.set(res.id, statusBadge);
        }
        const bob = Math.sin(this.pulseTime * 5 + idx * 1.3) * 2.2;
        if (needsHelp) {
          statusBadge.setText(isSnowScenario ? '🥶 寒そう' : '🆘 助けて');
          statusBadge.setColor('#991b1b');
          statusBadge.setBackgroundColor('#fee2e2');
        } else {
          statusBadge.setText(res.assistanceDispatched ? '🦺 支援移動' : '🚶 避難中');
          statusBadge.setColor('#075985');
          statusBadge.setBackgroundColor('#e0f2fe');
        }
        statusBadge.setPosition(px, py - 26 + bob);
        statusBadge.setScale(labelScale);
        statusBadge.setVisible(true);
      } else if (statusBadge) {
        statusBadge.setVisible(false);
      }
    });

    for (const [id, txt] of this.residentStatusTexts.entries()) {
      if (!seenIds.has(id)) {
        txt.setVisible(false);
      }
    }
  }

  private emitOngoingDisasterParticles(dt: number): void {
    this.hazardFxAccum += dt;
    if (this.hazardFxAccum < 0.08) return;
    this.hazardFxAccum = 0;

    // Fire & smoke on burning buildings
    for (const f of FACILITIES) {
      const fst = this.engine.facilities[f.id];
      if (!fst) continue;
      const pos = this.gridToIso(f.gx, f.gy);

      if (fst.fireActive) {
        this.animator.spawnSingleParticle({
          kind: 'flame',
          x: pos.x + (Math.random() - 0.5) * 28,
          y: pos.y - 24 + (Math.random() - 0.5) * 10,
          vx: (Math.random() - 0.5) * 12,
          vy: -38 - Math.random() * 24,
          maxLife: 0.42,
          size: 7 + Math.random() * 5,
          color: Math.random() > 0.4 ? 0xf97316 : 0xfacc15,
          rotation: 0,
          vRot: 0,
        });
        if (Math.random() < 0.65) {
          this.animator.spawnSingleParticle({
            kind: 'smoke',
            x: pos.x + (Math.random() - 0.5) * 20,
            y: pos.y - 42,
            vx: -10 + (Math.random() - 0.5) * 14,
            vy: -34 - Math.random() * 18,
            maxLife: 0.95,
            size: 8 + Math.random() * 5,
            color: 0x475569,
            rotation: 0,
            vRot: 0,
          });
        }
      }

      // Landslide tumbling pebbles & dust on hillside
      if (fst.slopeWarning) {
        if (Math.random() < 0.55) {
          this.animator.spawnSingleParticle({
            kind: 'pebble',
            x: pos.x + (Math.random() - 0.5) * 40,
            y: pos.y - 28,
            vx: 18 + Math.random() * 28,
            vy: -14 + Math.random() * 10,
            maxLife: 0.65,
            size: 3.5 + Math.random() * 2.5,
            color: Math.random() > 0.5 ? 0x92400e : 0x78716c,
            rotation: 0,
            vRot: 0,
          });
        }
        if (Math.random() < 0.45) {
          this.animator.spawnSingleParticle({
            kind: 'dust',
            x: pos.x + (Math.random() - 0.5) * 34,
            y: pos.y - 6,
            vx: 10 + Math.random() * 15,
            vy: -12 - Math.random() * 10,
            maxLife: 0.7,
            size: 6 + Math.random() * 4,
            color: 0xd6d3d1,
            rotation: 0,
            vRot: 0,
          });
        }
      }

      // Power outage occasional electric spark
      if (fst.powerOutage && Math.random() < 0.22) {
        this.animator.spawnSingleParticle({
          kind: 'spark',
          x: pos.x + (Math.random() - 0.5) * 26,
          y: pos.y - 30,
          vx: (Math.random() - 0.5) * 40,
          vy: -20 + Math.random() * 20,
          maxLife: 0.26,
          size: 7,
          color: 0xfef08a,
          rotation: 0,
          vRot: 0,
        });
      }
    }

    // Raindrop ground splashes & typhoon blowing leaves
    const weather = this.engine.weather;
    if (weather === 'rain' || weather === 'heavy_rain' || weather === 'typhoon_storm') {
      const splashCount = weather === 'rain' ? 1 : 2;
      for (let i = 0; i < splashCount; i++) {
        const rgx = Math.random() * (TOWN_GRID_SIZE - 1);
        const rgy = Math.random() * (TOWN_GRID_SIZE - 1);
        const p = this.gridToIso(rgx, rgy);
        this.animator.spawnSingleParticle({
          kind: 'splash',
          x: p.x,
          y: p.y,
          vx: 0,
          vy: 0,
          maxLife: 0.35,
          size: 3,
          color: 0xe0f2fe,
          rotation: 0,
          vRot: 0,
        });
      }
      if (weather === 'typhoon_storm') {
        const p = this.gridToIso(Math.random() * 6, Math.random() * 6);
        this.animator.spawnSingleParticle({
          kind: 'leaf',
          x: p.x + 80,
          y: p.y - 40,
          vx: -210 - Math.random() * 110,
          vy: 35 + Math.random() * 45,
          maxLife: 0.9,
          size: 4.5,
          color: Math.random() > 0.4 ? 0x22c55e : 0x84cc16,
          rotation: Math.random() * 3,
          vRot: 8,
        });
      }
    }
  }

  private drawWeatherOverlay(dt: number): void {
    const g = this.weatherGfx;
    g.clear();
    const w = this.scale.width;
    const h = this.scale.height;
    const dpr = this.getDpr();

    const weather = this.engine.weather;
    const dType = this.engine.scenario.disasterType;
    const isPlaying = this.engine.screen === 'playing';
    const isRainScenario = dType === 'flood' || dType === 'typhoon' || dType === 'landslide';
    const isPhase1Approach = isPlaying && weather === 'cloudy' && isRainScenario;
    const isTyphoon = weather === 'typhoon_storm';
    const isHeavyRain = weather === 'heavy_rain';
    const isRain = weather === 'rain';
    const isBlizzard = weather === 'blizzard';
    const isSnow = weather === 'snow';
    const isSnowAftermath = isPlaying && dType === 'snow' && weather === 'aftermath';

    // Determine weather intensity profile
    let rainActive = false;
    let snowActive = false;
    let farSnowCount = 0;
    let nearSnowCount = 0;
    let farRainCount = 0;
    let nearRainCount = 0;
    let windXMul = 1.0;
    let windYMul = 1.0;
    let streakLenMul = 1.0;
    let windStreakCount = 0;
    let debrisCount = 0;
    let mistAlphaMul = 0;
    let tintColor = 0x1e3a8a;
    let tintAlpha = 0;

    if (isBlizzard) {
      snowActive = true;
      farSnowCount = 115;
      nearSnowCount = 75;
      windXMul = 4.6 + this.gustIntensity * 2.4;
      windYMul = 1.55 + this.gustIntensity * 0.4;
      windStreakCount = 24;
      mistAlphaMul = 0.95 + this.gustIntensity * 0.45;
      tintColor = 0xdbeafe;
      tintAlpha = 0.14 + this.gustIntensity * 0.05;
    } else if (isSnow) {
      snowActive = true;
      farSnowCount = 75;
      nearSnowCount = 42;
      windXMul = 1.25;
      windYMul = 0.95;
      windStreakCount = 5;
      mistAlphaMul = 0.32;
      tintColor = 0xe0f2fe;
      tintAlpha = 0.08;
    } else if (isSnowAftermath) {
      snowActive = true;
      farSnowCount = 28;
      nearSnowCount = 14;
      windXMul = 0.7;
      windYMul = 0.65;
      mistAlphaMul = 0.12;
      tintColor = 0xf0f9ff;
      tintAlpha = 0.05;
    } else if (isTyphoon) {
      rainActive = true;
      farRainCount = 150;
      nearRainCount = 90;
      windXMul = 3.2 + this.gustIntensity * 1.9;
      windYMul = 1.45 + this.gustIntensity * 0.35;
      streakLenMul = 1.25 + this.gustIntensity * 0.3;
      windStreakCount = this.windStreaks.length; // 42 prominent ribbons
      debrisCount = this.windDebris.length; // 26 blowing leaves/twigs
      mistAlphaMul = 1.0 + this.gustIntensity * 0.55;
      tintColor = 0x0f172a;
      tintAlpha = 0.2 + this.gustIntensity * 0.05;
    } else if (isHeavyRain) {
      rainActive = true;
      farRainCount = 135;
      nearRainCount = 72;
      windXMul = 1.55 + this.gustIntensity * 0.65;
      windYMul = 1.32 + this.gustIntensity * 0.18;
      streakLenMul = 1.15;
      windStreakCount = 18;
      debrisCount = 8;
      mistAlphaMul = 0.72 + this.gustIntensity * 0.25;
      tintColor = 0x1e3a8a;
      tintAlpha = 0.17;
    } else if (isRain) {
      rainActive = true;
      farRainCount = 95;
      nearRainCount = 42;
      windXMul = 1.05;
      windYMul = 1.05;
      streakLenMul = 0.98;
      windStreakCount = 10;
      debrisCount = 0;
      mistAlphaMul = 0.42;
      tintColor = 0x1e3a8a;
      tintAlpha = 0.11;
    } else if (isPhase1Approach) {
      // Phase 1 approaching weather: light diagonal rain & rising wind cues (typhoon stronger)
      rainActive = true;
      const isTyApproach = dType === 'typhoon';
      farRainCount = isTyApproach ? 48 : 38;
      nearRainCount = isTyApproach ? 18 : 12;
      windXMul = isTyApproach ? 1.5 : 0.8;
      windYMul = 0.85;
      streakLenMul = 0.78;
      windStreakCount = isTyApproach ? 14 : 5;
      debrisCount = isTyApproach ? 7 : 0;
      mistAlphaMul = isTyApproach ? 0.32 : 0.2;
      tintColor = 0x334155;
      tintAlpha = isTyApproach ? 0.08 : 0.05;
    } else if (weather === 'cloudy') {
      tintColor = 0x64748b;
      tintAlpha = 0.08;
    } else if (weather === 'aftermath') {
      tintColor = 0xfef3c7;
      tintAlpha = 0.06;
    }

    // 1. Subtle storm atmosphere wash (kept light so miniature town & UI remain crystal clear)
    if (tintAlpha > 0) {
      g.fillStyle(tintColor, tintAlpha);
      g.fillRect(0, 0, w, h);
    }

    // 2. Drifting translucent rain/storm mist bands
    if (mistAlphaMul > 0) {
      const mistCol = isTyphoon ? 0xcbd5e1 : 0xe0f2fe;
      const gustBoost = 1 + this.gustIntensity * 0.9;
      for (const m of this.mistBands) {
        m.x -= m.speed * gustBoost * dpr * dt;
        const mw = m.w * dpr;
        const mh = m.h * dpr;
        if (m.x + mw < -60 * dpr) {
          m.x = w + mw + Math.random() * 140 * dpr;
          m.y = (0.08 + Math.random() * 0.84) * h;
        }
        g.fillStyle(mistCol, Math.min(0.14, m.alpha * mistAlphaMul));
        g.fillEllipse(m.x, m.y, mw, mh);
      }
    }

    // 3. Full-screen diagonal raindrops (2 depth layers, batched into 2 single strokePath calls)
    if (rainActive) {
      const slantFactor = isTyphoon
        ? 0.095 + this.gustIntensity * 0.045
        : isHeavyRain
          ? 0.045 + this.gustIntensity * 0.018
          : isPhase1Approach && dType === 'typhoon'
            ? 0.048
            : 0.028;

      // Far layer (fine, slightly softer rain across whole screen)
      g.lineStyle(
        (isTyphoon ? 1.5 : isHeavyRain ? 1.35 : 1.15) * dpr,
        0xbae6fd,
        isTyphoon ? 0.44 : isHeavyRain ? 0.4 : isRain ? 0.34 : 0.28,
      );
      g.beginPath();
      let farDrawn = 0;
      for (let i = 0; i < this.rainDrops.length && farDrawn < farRainCount; i++) {
        const drop = this.rainDrops[i];
        if (drop.layer !== 0) continue;
        farDrawn++;
        drop.x += drop.vx * dpr * dt * windXMul;
        drop.y += drop.vy * dpr * dt * windYMul;
        if (drop.y > h + 30 * dpr) {
          drop.y = -30 * dpr - Math.random() * 40 * dpr;
          drop.x = Math.random() * (w + 360 * dpr);
        }
        if (drop.x < -120 * dpr) {
          drop.x = w + 120 * dpr + Math.random() * 140 * dpr;
        }
        const dx = drop.vx * slantFactor * dpr;
        const dy = drop.len * streakLenMul * dpr;
        g.moveTo(drop.x, drop.y);
        g.lineTo(drop.x + dx, drop.y + dy);
      }
      g.strokePath();

      // Near layer (bright, crisp foreground rain streaks)
      g.lineStyle(
        (isTyphoon ? 2.5 : isHeavyRain ? 2.2 : isRain ? 1.85 : 1.5) * dpr,
        0xf0f9ff,
        isTyphoon ? 0.74 : isHeavyRain ? 0.66 : isRain ? 0.54 : 0.42,
      );
      g.beginPath();
      let nearDrawn = 0;
      for (let i = 0; i < this.rainDrops.length && nearDrawn < nearRainCount; i++) {
        const drop = this.rainDrops[i];
        if (drop.layer !== 1) continue;
        nearDrawn++;
        drop.x += drop.vx * dpr * dt * windXMul;
        drop.y += drop.vy * dpr * dt * windYMul;
        if (drop.y > h + 40 * dpr) {
          drop.y = -40 * dpr - Math.random() * 50 * dpr;
          drop.x = Math.random() * (w + 420 * dpr);
        }
        if (drop.x < -140 * dpr) {
          drop.x = w + 140 * dpr + Math.random() * 160 * dpr;
        }
        const dx = drop.vx * slantFactor * 1.15 * dpr;
        const dy = drop.len * streakLenMul * dpr;
        g.moveTo(drop.x, drop.y);
        g.lineTo(drop.x + dx, drop.y + dy);
      }
      g.strokePath();
    }

    // 4. Flowing curved wind streaks / gust ribbons across the entire screen
    if (windStreakCount > 0) {
      const speedMul = isTyphoon
        ? 1.18 + this.gustIntensity * 0.65
        : isHeavyRain
          ? 0.78 + this.gustIntensity * 0.25
          : 0.62;
      const alphaMul = isTyphoon
        ? 0.95 + this.gustIntensity * 0.4
        : isHeavyRain
          ? 0.55
          : isPhase1Approach && dType === 'typhoon'
            ? 0.6
            : 0.36;

      for (let i = 0; i < windStreakCount; i++) {
        const s = this.windStreaks[i];
        s.x += s.vx * speedMul * dpr * dt;
        s.y += s.vy * speedMul * dpr * dt;
        if (s.x < -(s.len + 60) * dpr || s.y > h + 60 * dpr) {
          s.x = w + Math.random() * 280 * dpr;
          s.y = Math.random() * (h * 0.92);
        }

        const len = s.len * (isTyphoon ? 1.15 + this.gustIntensity * 0.25 : 0.85) * dpr;
        const slopeY = len * (isTyphoon ? 0.16 : 0.11);
        const wave = Math.sin(this.pulseTime * 5 + s.phase) * s.curve * dpr;
        const a = Math.min(0.75, s.alpha * alphaMul);

        // Soft outer wind ribbon
        g.lineStyle((s.thickness + 1.4) * dpr, 0xbae6fd, a * 0.42);
        g.beginPath();
        g.moveTo(s.x, s.y);
        g.lineTo(s.x - len * 0.35, s.y + slopeY * 0.35 - wave * 0.45);
        g.lineTo(s.x - len * 0.72, s.y + slopeY * 0.72 + wave * 0.35);
        g.lineTo(s.x - len, s.y + slopeY);
        g.strokePath();

        // Crisp bright wind core
        g.lineStyle(s.thickness * 0.75 * dpr, 0xf8fafc, a);
        g.beginPath();
        g.moveTo(s.x - len * 0.12, s.y + slopeY * 0.12 - wave * 0.2);
        g.lineTo(s.x - len * 0.45, s.y + slopeY * 0.45 - wave * 0.4);
        g.lineTo(s.x - len * 0.82, s.y + slopeY * 0.82 + wave * 0.25);
        g.strokePath();
      }
    }

    // 5. Screen-space tumbling leaves / petals / twigs swept by gusts
    if (debrisCount > 0) {
      const dSpeedMul = isTyphoon ? 1.05 + this.gustIntensity * 0.65 : 0.68;
      for (let i = 0; i < debrisCount; i++) {
        const d = this.windDebris[i];
        d.x += d.vx * dSpeedMul * dpr * dt;
        d.y += (d.vy + Math.sin(this.pulseTime * 6 + d.wobblePhase) * 65) * dSpeedMul * dpr * dt;
        d.rot += d.vRot * dt;

        if (d.x < -50 * dpr || d.y > h + 50 * dpr || d.y < -60 * dpr) {
          d.x = w + 30 * dpr + Math.random() * 220 * dpr;
          d.y = Math.random() * (h * 0.88);
        }

        const sz = d.size * dpr;
        const cos = Math.cos(d.rot);
        const sin = Math.sin(d.rot);
        if (d.kind === 'twig') {
          g.lineStyle(2.2 * dpr, d.color, 0.85);
          g.beginPath();
          g.moveTo(d.x - cos * sz, d.y - sin * sz);
          g.lineTo(d.x + cos * sz, d.y + sin * sz);
          g.strokePath();
        } else {
          // Diamond-leaf silhouette rotated cleanly in flight
          const px1 = d.x + cos * sz;
          const py1 = d.y + sin * sz;
          const px2 = d.x - sin * sz * 0.45;
          const py2 = d.y + cos * sz * 0.45;
          const px3 = d.x - cos * sz;
          const py3 = d.y - sin * sz;
          const px4 = d.x + sin * sz * 0.45;
          const py4 = d.y - cos * sz * 0.45;
          g.fillStyle(d.color, isTyphoon ? 0.88 : 0.72);
          g.beginPath();
          g.moveTo(px1, py1);
          g.lineTo(px2, py2);
          g.lineTo(px3, py3);
          g.lineTo(px4, py4);
          g.closePath();
          g.fillPath();
        }
      }
    }

    // 5b. Falling snow / swirling blizzard flakes (2 depth layers)
    if (snowActive) {
      let farDrawn = 0;
      let nearDrawn = 0;
      for (let i = 0; i < this.snowFlakes.length; i++) {
        const sf = this.snowFlakes[i];
        if (sf.layer === 0) {
          if (farDrawn >= farSnowCount) continue;
          farDrawn++;
        } else {
          if (nearDrawn >= nearSnowCount) continue;
          nearDrawn++;
        }
        const sway = Math.sin(this.pulseTime * (isBlizzard ? 4.5 : 2.1) + sf.phase) * (isBlizzard ? 26 : 18);
        sf.x += (sf.vx * windXMul + sway) * dpr * dt;
        sf.y += sf.vy * windYMul * dpr * dt;

        if (sf.y > h + 20 * dpr) {
          sf.y = -18 * dpr - Math.random() * 30 * dpr;
          sf.x = Math.random() * (w + 260 * dpr);
        }
        if (sf.x < -30 * dpr) {
          sf.x = w + 24 * dpr + Math.random() * 140 * dpr;
        } else if (sf.x > w + 180 * dpr) {
          sf.x = -20 * dpr;
        }

        const r = sf.radius * dpr;
        g.fillStyle(sf.layer === 1 ? 0xffffff : 0xe0f2fe, sf.alpha);
        g.fillCircle(sf.x, sf.y, r);
      }
    }

    // 6. Brief dramatic red/amber flash when a sudden emergency event triggers
    if (this.suddenFlashTimer > 0) {
      const flashPulse = Math.sin((this.suddenFlashTimer / 0.78) * Math.PI * 3);
      const alpha = Math.max(0, flashPulse) * 0.22 * (this.suddenFlashTimer / 0.78);
      if (alpha > 0.005) {
        g.fillStyle(0xdc2626, alpha);
        g.fillRect(0, 0, w, h);
      }
    }
  }

  private handleMapTap(screenX: number, screenY: number): void {
    const localX = (screenX - this.worldContainer.x) / this.worldContainer.scaleX;
    const localY = (screenY - this.worldContainer.y) / this.worldContainer.scaleY;

    let bestTarget: TargetSelection = null;
    let bestDist = 92;

    for (const f of FACILITIES) {
      const pos = this.gridToIso(f.gx, f.gy);
      const d = Phaser.Math.Distance.Between(localX, localY, pos.x, pos.y - 16);
      if (d < bestDist) {
        bestDist = d;
        bestTarget = { kind: 'facility', id: f.id };
      }
    }

    for (const r of ROADS) {
      const pos = this.gridToIso(r.gx, r.gy);
      const d = Phaser.Math.Distance.Between(localX, localY, pos.x, pos.y);
      if (d < bestDist) {
        bestDist = d;
        bestTarget = { kind: 'road', id: r.id };
      }
    }

    if (!bestTarget) {
      const { gx, gy } = this.isoToGrid(localX, localY);
      if (Math.round(gy) === 5 && gx >= -0.5 && gx <= TOWN_GRID_SIZE - 0.5) {
        bestTarget =
          Math.round(gx) === 3
            ? { kind: 'road', id: 'road_river_bridge' }
            : { kind: 'facility', id: 'river' };
      }
    }

    if (bestTarget) {
      if (bestTarget.kind === 'facility') {
        this.buildingBounce.set(bestTarget.id, 0.7);
      }
      this.engine.inspectMapTarget(bestTarget);
    }
  }

  private setupCameraInput(): void {
    const getPointerDist = (): number => {
      const pts = Array.from(this.activePointers.values());
      if (pts.length < 2) return 0;
      return Phaser.Math.Distance.Between(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
    };

    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      if (this.engine.screen !== 'playing') return;
      if (this.engine.statusModalTab) return;

      this.activePointers.set(pointer.id, { x: pointer.x, y: pointer.y });
      if (this.activePointers.size === 1) {
        this.dragPointerId = pointer.id;
        this.dragStartX = pointer.x;
        this.dragStartY = pointer.y;
        this.dragStartPanX = this.targetPanX;
        this.dragStartPanY = this.targetPanY;
        this.didDrag = false;
      } else if (this.activePointers.size === 2) {
        this.dragPointerId = null;
        this.didDrag = true;
        this.pinchStartDist = Math.max(1, getPointerDist());
        this.pinchStartZoom = this.targetZoom;
      }
    });

    this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      if (!this.activePointers.has(pointer.id)) return;
      this.activePointers.set(pointer.id, { x: pointer.x, y: pointer.y });

      if (this.activePointers.size >= 2) {
        const dist = getPointerDist();
        if (this.pinchStartDist > 1 && dist > 1) {
          this.targetZoom = Phaser.Math.Clamp(this.pinchStartZoom * (dist / this.pinchStartDist), 1.0, 2.2);
          this.clampPan();
        }
        return;
      }

      if (this.dragPointerId === pointer.id) {
        const dpr = this.getDpr();
        const dx = pointer.x - this.dragStartX;
        const dy = pointer.y - this.dragStartY;
        if (!this.didDrag && Math.hypot(dx, dy) > 9 * dpr) {
          this.didDrag = true;
        }
        if (this.didDrag) {
          this.targetPanX = this.dragStartPanX + dx;
          this.targetPanY = this.dragStartPanY + dy;
          this.clampPan();
        }
      }
    });

    const onPointerEnd = (pointer: Phaser.Input.Pointer) => {
      const wasTracked = this.activePointers.delete(pointer.id);
      if (!wasTracked) return;

      if (
        this.dragPointerId === pointer.id &&
        !this.didDrag &&
        this.engine.screen === 'playing' &&
        !this.engine.statusModalTab
      ) {
        this.handleMapTap(pointer.x, pointer.y);
      }

      if (this.activePointers.size === 0) {
        this.dragPointerId = null;
        this.didDrag = false;
      } else if (this.activePointers.size === 1) {
        const [remainId, pos] = Array.from(this.activePointers.entries())[0];
        this.dragPointerId = remainId;
        this.dragStartX = pos.x;
        this.dragStartY = pos.y;
        this.dragStartPanX = this.targetPanX;
        this.dragStartPanY = this.targetPanY;
      }
    };

    this.input.on('pointerup', onPointerEnd);
    this.input.on('pointerupoutside', onPointerEnd);
    this.input.on('gameout', () => {
      this.activePointers.clear();
      this.dragPointerId = null;
    });

    this.input.on(
      'wheel',
      (
        _pointer: Phaser.Input.Pointer,
        _gameObjects: Phaser.GameObjects.GameObject[],
        _deltaX: number,
        deltaY: number,
      ) => {
        if (this.engine.screen !== 'playing' || this.engine.statusModalTab) return;
        const step = deltaY > 0 ? -0.16 : 0.16;
        this.zoomBy(step);
      },
    );
  }

  zoomBy(delta: number): void {
    this.targetZoom = Phaser.Math.Clamp(this.targetZoom + delta, 1.0, 2.2);
    if (this.targetZoom <= 1.02) {
      this.targetZoom = 1.0;
      this.targetPanX = 0;
      this.targetPanY = 0;
    }
    this.clampPan();
  }

  resetCameraView(immediate = false): void {
    this.targetZoom = 1.0;
    this.targetPanX = 0;
    this.targetPanY = 0;
    if (immediate) {
      this.userZoom = 1.0;
      this.panX = 0;
      this.panY = 0;
    }
  }

  private clampPan(): void {
    const scale = this.baseScale * this.targetZoom;
    const isPortrait = this.scale.width < this.scale.height;
    const extraZoom = Math.max(0, this.targetZoom - 1);
    // Allow gentle edge peek at 1x on portrait and generous panning when zoomed in
    const maxPanX = (isPortrait ? 55 : 24) * this.getDpr() + 480 * scale * extraZoom;
    const maxPanY = 24 * this.getDpr() + 340 * scale * extraZoom;
    this.targetPanX = Phaser.Math.Clamp(this.targetPanX, -maxPanX, maxPanX);
    this.targetPanY = Phaser.Math.Clamp(this.targetPanY, -maxPanY, maxPanY);
  }

  private applyCameraTransform(): void {
    if (!this.worldContainer) return;
    const scale = this.baseScale * this.userZoom;
    const centerYOfBoard = (TOWN_GRID_SIZE - 1) * (TILE_H / 2);

    this.worldContainer.setScale(scale);
    // Zoom smoothly around the framed town center (baseX, baseY)
    this.worldContainer.x = this.baseX + this.panX;
    this.worldContainer.y = this.baseY - centerYOfBoard * scale + 10 * scale + this.panY;

    if (Math.abs(scale - this.lastAppliedWorldScale) > 0.002) {
      this.lastAppliedWorldScale = scale;
      this.refreshLabelScales();
    }
  }

  private refreshLabelScales(): void {
    const labelScale = this.computeLabelScale();
    for (const label of this.labelTexts.values()) {
      label.setScale(labelScale);
    }
    for (const badge of this.badgeTexts.values()) {
      badge.setScale(labelScale * 1.04);
    }
    if (this.activeMarkerText) {
      this.activeMarkerText.setScale(labelScale * 1.12);
    }
  }

  /** Keep labels crisp and readable across both portrait mobile and wide desktop */
  private computeLabelScale(): number {
    const dpr = this.getDpr();
    const worldScale = this.worldContainer?.scaleX || this.baseScale || 1;
    // Target ~11.5-14.5 CSS px effective height for facility labels
    const effective = (18 * worldScale) / dpr;
    if (effective < 11.5) {
      return Phaser.Math.Clamp((11.5 * dpr) / (18 * worldScale), 0.72, 1.38);
    }
    if (effective > 14.5) {
      return Phaser.Math.Clamp((14.5 * dpr) / (18 * worldScale), 0.52, 1.05);
    }
    return 0.86;
  }

  layoutCamera(): void {
    if (!this.worldContainer) return;
    const vw = this.scale.width;
    const vh = this.scale.height;
    const dpr = this.getDpr();
    const vwCss = vw / dpr;
    const vhCss = vh / dpr;

    // Fit around the actual facilities + labels bounding box (~924 wide x 760 tall)
    // so the town fills the viewport generously without clipping any facility or label
    const isPlaying = this.engine?.screen === 'playing';
    const isPortrait = vw < vh;

    if (!isPlaying) {
      const fitW = isPortrait ? 940 : 1080;
      const fitH = 760;
      this.baseScale = Math.min((vw - 12 * dpr) / fitW, (vh - 24 * dpr) / fitH, 1.65 * dpr);
      this.baseX = vw / 2;
      this.baseY = vh / 2;
    } else if (isPortrait) {
      // Measure live top HUD & bottom event card so the town centers cleanly in the exact open window
      const topHudEl = document.getElementById('top-hud');
      const cardEl = document.getElementById('event-card');
      const measuredTop = topHudEl ? topHudEl.getBoundingClientRect().bottom + 4 : 92;
      const topCss = Phaser.Math.Clamp(measuredTop, 48, 118);
      const measuredCardH =
        cardEl && cardEl.getBoundingClientRect().height > 80
          ? vhCss - cardEl.getBoundingClientRect().top + 6
          : Math.min(320, vhCss * 0.39);
      const cardReserveCss = Phaser.Math.Clamp(measuredCardH, 230, vhCss * 0.44);

      const topMargin = topCss * dpr;
      const cardReserve = cardReserveCss * dpr;
      const availW = Math.max(240 * dpr, vw - 6 * dpr);
      const availH = Math.max(210 * dpr, vh - topMargin - cardReserve);

      // Tight facility-aware width lets the isometric town look big & lush on tall portrait screens
      const fitW = 928;
      const fitH = 755;
      this.baseScale = Math.min(availW / fitW, availH / fitH, 1.65 * dpr);
      this.baseX = vw / 2;
      this.baseY = topMargin + availH / 2;
    } else {
      // Landscape / Desktop: generous left/center town beside right event card
      const topHudEl = document.getElementById('top-hud');
      const cardEl = document.getElementById('event-card');
      const measuredTop = topHudEl ? topHudEl.getBoundingClientRect().bottom + 4 : vhCss < 460 ? 48 : 58;
      const topCss = Phaser.Math.Clamp(measuredTop, 44, 78);
      const defaultCardW = vwCss >= 980 ? 404 : Math.min(355, vwCss * 0.43);
      const measuredRightW =
        cardEl && cardEl.getBoundingClientRect().width > 120
          ? vwCss - cardEl.getBoundingClientRect().left + 8
          : defaultCardW;
      const rightCardReserve = Phaser.Math.Clamp(measuredRightW, 280, vwCss * 0.46) * dpr;

      const topMargin = topCss * dpr;
      const bottomMargin = 10 * dpr;
      const availW = Math.max(260 * dpr, vw - rightCardReserve - 12 * dpr);
      const availH = Math.max(190 * dpr, vh - topMargin - bottomMargin);

      const fitW = vwCss < 900 ? 960 : 1040;
      const fitH = 765;
      this.baseScale = Math.min(availW / fitW, availH / fitH, 1.65 * dpr);
      this.baseX = 6 * dpr + availW / 2;
      this.baseY = topMargin + availH / 2;
    }

    this.clampPan();
    this.lastAppliedWorldScale = 0;
    this.applyCameraTransform();
  }

  update(_time: number, delta: number): void {
    const dt = Math.min(delta / 1000, 0.05);

    // Smoothly interpolate interactive camera zoom & pan
    const camLerp = Math.min(1, dt * 12);
    if (
      Math.abs(this.userZoom - this.targetZoom) > 0.001 ||
      Math.abs(this.panX - this.targetPanX) > 0.25 ||
      Math.abs(this.panY - this.targetPanY) > 0.25
    ) {
      this.userZoom = Phaser.Math.Linear(this.userZoom, this.targetZoom, camLerp);
      this.panX = Phaser.Math.Linear(this.panX, this.targetPanX, camLerp);
      this.panY = Phaser.Math.Linear(this.panY, this.targetPanY, camLerp);
      this.applyCameraTransform();
    }

    const isTyphoon = this.engine.weather === 'typhoon_storm';
    const waveSpeed = isTyphoon
      ? 5.4
      : this.engine.weather === 'heavy_rain'
        ? 4.0
        : this.engine.weather === 'rain'
          ? 3.1
          : 2.2;
    this.waterWavePhase += dt * waveSpeed;
    this.pulseTime += dt;

    // Smooth organic wind gust pulses for typhoon, blizzard, & heavy rain
    const isBlizzard = this.engine.weather === 'blizzard';
    const gustWave =
      Math.max(0, Math.sin(this.pulseTime * 1.45) * 0.65 + Math.sin(this.pulseTime * 3.1) * 0.35);
    const targetGust =
      isTyphoon || isBlizzard
        ? Math.pow(gustWave, 1.35)
        : this.engine.weather === 'heavy_rain'
          ? Math.pow(gustWave, 1.8) * 0.6
          : 0;
    this.gustIntensity = Phaser.Math.Linear(this.gustIntensity, targetGust, Math.min(1, dt * 4.5));

    // Smoothly animate rising/receding river water level
    this.displayedRiverLevel = Phaser.Math.Linear(
      this.displayedRiverLevel,
      this.engine.riverLevel,
      Math.min(1, dt * 3.5),
    );

    if (this.quakeWobble > 0) {
      this.quakeWobble = Math.max(0, this.quakeWobble - dt * 1.15);
    }
    if (this.suddenFlashTimer > 0) {
      this.suddenFlashTimer = Math.max(0, this.suddenFlashTimer - dt);
    }
    if (this.suddenShockwaveTimer > 0) {
      this.suddenShockwaveTimer = Math.max(0, this.suddenShockwaveTimer - dt * 1.45);
    }
    if (this.markerPopTimer > 0) {
      this.markerPopTimer = Math.max(0, this.markerPopTimer - dt);
    }

    this.engine.advanceSim(dt);

    // Collect blocked road coords so ambient cars turn around naturally
    const blockedCoords = new Set<string>();
    for (const r of ROADS) {
      const st = this.engine.roads[r.id];
      if (st && (st.blocked || st.flooded || st.debrisBlocked || st.snowBlocked)) {
        blockedCoords.add(`${r.gx},${r.gy}`);
      }
    }

    this.emitOngoingDisasterParticles(dt);
    this.animator.update(dt, this.engine.weather, blockedCoords, (gx, gy) => this.gridToIso(gx, gy));

    this.drawSkyBackdrop(dt);
    this.drawRiverAndBridge();
    this.drawEventSpotlight();
    this.drawEntitiesAndResidents();

    this.particleGfx.clear();
    this.animator.drawParticles(this.particleGfx);

    this.drawWeatherOverlay(dt);

    // Update building bounce, earthquake wobble, and typhoon wind sway
    const focus = this.engine.getActiveFocusTarget();
    const baseScale = (TILE_W * 1.24) / 320;
    let idx = 0;
    for (const [id, sprite] of this.buildingSprites.entries()) {
      const base = this.buildingBasePos.get(id);
      if (!base) continue;

      const isFocused =
        this.engine.screen === 'playing' && focus?.kind === 'facility' && focus.id === id;
      let targetScale = isFocused ? baseScale * 1.09 : baseScale;

      // Subtle living breathing pulse on focused building
      if (isFocused) {
        targetScale *= 1 + Math.sin(this.pulseTime * 5.2) * 0.025;
      }

      // Pop-in / choice bounce decay
      let bounce = this.buildingBounce.get(id) ?? 0;
      let sx = targetScale;
      let sy = targetScale;
      if (bounce > 0) {
        bounce = Math.max(0, bounce - dt * 2.4);
        this.buildingBounce.set(id, bounce);
        const wave = Math.sin(bounce * Math.PI * 2.5) * bounce * 0.16;
        sx = targetScale * (1 - wave * 0.5);
        sy = targetScale * (1 + wave);
      }
      sprite.setScale(sx, sy);

      // Combine typhoon sway (gust-modulated) & earthquake wobble
      let rot = 0;
      let dx = 0;
      if (isTyphoon) {
        const gustBoost = 1 + this.gustIntensity * 0.85;
        const amp = (id === 'park' || id === 'hill' ? 0.04 : 0.018) * gustBoost;
        rot += Math.sin(this.pulseTime * 9.5 + idx * 1.1) * amp;
        dx += Math.sin(this.pulseTime * 11 + idx) * (id === 'park' ? 3.0 : 1.2) * gustBoost;
      }
      if (this.quakeWobble > 0) {
        rot += Math.sin(this.pulseTime * 36 + idx * 1.7) * 0.055 * this.quakeWobble;
        dx += Math.sin(this.pulseTime * 42 + idx) * 4.5 * this.quakeWobble;
      }

      sprite.setRotation(rot);
      sprite.x = base.x + dx;
      idx++;
    }

    // Gentle floating bob + pop-in overshoot on the active event marker
    if (this.activeMarkerText && this.activeMarkerText.visible) {
      const coords = this.getTargetCoords(focus);
      if (coords) {
        const pos = this.gridToIso(coords.gx, coords.gy);
        const baseY =
          coords.isFacility && coords.id !== 'river' ? pos.y - TILE_H * 1.02 : pos.y - 28;
        this.activeMarkerText.y = baseY + Math.sin(this.pulseTime * 5.5) * 4.5;
        const baseMarkerScale = this.computeLabelScale() * 1.12;
        if (this.markerPopTimer > 0) {
          const p = this.markerPopTimer / 0.42;
          const overshoot = 1 + Math.sin(p * Math.PI) * 0.28;
          this.activeMarkerText.setScale(baseMarkerScale * overshoot);
        } else {
          this.activeMarkerText.setScale(baseMarkerScale);
        }
      }
    }

    // Update rising floating feedback popups
    for (let i = this.floatingPopups.length - 1; i >= 0; i--) {
      const fp = this.floatingPopups[i];
      fp.life -= dt;
      if (fp.life <= 0) {
        fp.text.destroy();
        this.floatingPopups.splice(i, 1);
        continue;
      }
      fp.text.y += fp.vy * dt;
      fp.vy *= 0.96;
      const ratio = fp.life / fp.maxLife;
      fp.text.setAlpha(ratio < 0.35 ? ratio / 0.35 : 1);
    }

    // Update gently bobbing speech-bubble reactions
    for (let i = this.speechBubbles.length - 1; i >= 0; i--) {
      const sb = this.speechBubbles[i];
      sb.life -= dt;
      if (sb.life <= 0) {
        sb.text.destroy();
        this.speechBubbles.splice(i, 1);
        continue;
      }
      const ratio = sb.life / sb.maxLife;
      sb.text.y = sb.baseY + Math.sin(this.pulseTime * 4.5 + sb.phase) * 2.5 - (1 - ratio) * 6;
      sb.text.setAlpha(ratio < 0.25 ? ratio / 0.25 : 1);
    }
  }
}
