import Phaser from 'phaser';
import { SimulationEngine } from './sim/engine';
import { SoundController } from './audio/sound';
import { TownScene } from './scenes/TownScene';
import { UIManager } from './ui/UIManager';
import type { GameHandle, StatusTabId } from './types';

async function bootstrap(): Promise<void> {
  if (document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed even if font readiness rejects
    }
  }

  const engine = new SimulationEngine();
  const sound = new SoundController();
  const uiRoot = document.getElementById('ui-root')!;
  const ui = new UIManager(uiRoot, engine, sound);

  const townScene = new TownScene();
  townScene.setEngine(engine, () => ui.setSceneReady());

  const getDpr = () => Math.min(window.devicePixelRatio || 1, 2);
  const initDpr = getDpr();
  const initW = Math.max(1, Math.round(window.innerWidth * initDpr));
  const initH = Math.max(1, Math.round(window.innerHeight * initDpr));

  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'game-container',
    width: initW,
    height: initH,
    transparent: true,
    scale: {
      mode: Phaser.Scale.NONE,
      zoom: 1 / initDpr,
      autoCenter: Phaser.Scale.NO_CENTER,
    },
    render: {
      antialias: true,
      mipmapFilter: 'LINEAR_MIPMAP_LINEAR',
      roundPixels: false,
    },
    scene: [townScene],
  });

  // Handle HiDPI resize and WebGL context loss safely after boot
  game.events.once('ready', () => {
    const syncHiDpiSize = () => {
      if (!game.isBooted || !game.scale?.canvas) return;
      const dpr = getDpr();
      const w = Math.max(1, Math.round(window.innerWidth * dpr));
      const h = Math.max(1, Math.round(window.innerHeight * dpr));
      if (game.scale.zoom !== 1 / dpr) {
        game.scale.setZoom(1 / dpr);
      }
      if (game.scale.width !== w || game.scale.height !== h) {
        game.scale.resize(w, h);
      }
    };

    window.addEventListener('resize', syncHiDpiSize);
    window.addEventListener('orientationchange', syncHiDpiSize);
    game.events.once('destroy', () => {
      window.removeEventListener('resize', syncHiDpiSize);
      window.removeEventListener('orientationchange', syncHiDpiSize);
    });

    const canvas = game.canvas;
    if (canvas) {
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        engine.paused = true;
      });
      canvas.addEventListener('webglcontextrestored', () => {
        engine.paused = false;
      });
    }
  });

  // Expose deterministic window.game handle for playtesting & inspection
  const handle: GameHandle = {
    get state() {
      const shelteredCount = engine.residents.filter(
        (r) => r.status === 'sheltered' || r.status === 'safe_after',
      ).length;
      const totalPhaseEvents = engine.getPhaseEvents().length;
      return {
        screen: engine.screen,
        score:
          engine.lastEvaluation?.totalScore ??
          engine.choiceHistory.reduce((sum, c) => sum + c.score, 0),
        lives: 3,
        player: {
          scenarioId: engine.scenario.id,
          phase: engine.phase,
          alertLevel: engine.alertLevel,
          weather: engine.weather,
          isSuddenEvent: Boolean(engine.getCurrentEvent()?.isSuddenEvent && !engine.pendingFeedback),
          hazardOverlayOpen: engine.hazardOverlayOpen,
          shelteredCount,
          totalResidents: engine.residents.length,
          actionsDone: engine.choiceHistory.length,
          eventIndex: engine.eventIndex,
          totalPhaseEvents,
        },
      };
    },
    sim(seconds: number) {
      const step = 0.25;
      let remaining = Math.max(0, seconds);
      while (remaining > 0) {
        const dt = Math.min(step, remaining);
        engine.advanceSim(dt);
        remaining -= dt;
      }
    },
    pause() {
      engine.paused = true;
    },
    resume() {
      engine.paused = false;
    },
    selectScenario(id: string) {
      engine.selectScenario(id);
    },
    startMission(id?: string) {
      engine.startMission(id);
    },
    chooseOption(choiceId: string) {
      return engine.chooseOption(choiceId);
    },
    continueEvent() {
      engine.continueFromFeedback();
    },
    advancePhase() {
      engine.advancePhase();
    },
    openStatusModal(tab: StatusTabId | null) {
      engine.openStatusModal(tab);
    },
    toggleHazardMap(force?: boolean) {
      engine.toggleHazardMap(force);
    },
  };

  window.game = handle;
}

void bootstrap();
