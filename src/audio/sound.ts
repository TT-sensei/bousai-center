import { createAudio, type AudioManager } from '../localAudio';

export type SfxKey =
  | 'tap'
  | 'panel'
  | 'action_ok'
  | 'alert'
  | 'warning'
  | 'quake'
  | 'phase'
  | 'complete';

const AUDIO_URLS = {
  bgm_town: 'assets/audio/bgm_town.mp3',
  bgm_alert: 'assets/audio/bgm_alert.mp3',
  sfx_tap: 'assets/audio/sfx_tap.wav',
  sfx_panel: 'assets/audio/sfx_panel.wav',
  sfx_action_ok: 'assets/audio/sfx_action_ok.wav',
  sfx_alert: 'assets/audio/sfx_alert.wav',
  sfx_warning: 'assets/audio/sfx_warning.wav',
  sfx_quake: 'assets/audio/sfx_quake.wav',
  sfx_phase: 'assets/audio/sfx_phase.wav',
  sfx_complete: 'assets/audio/sfx_complete.wav',
} as const;

export class SoundController {
  private audio: AudioManager;
  private loaded = false;
  private currentBgm: 'town' | 'alert' | null = null;

  constructor() {
    this.audio = createAudio({
      bgmVolume: 0.34,
      sfxVolume: 0.65,
      muteStorageKey: 'bosai_center_muted',
      defaultSfxMinGapMs: 50,
    });
  }

  async preload(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    await this.audio.load(AUDIO_URLS);
  }

  unlock(): void {
    void this.audio.unlock();
    if (!this.loaded) {
      void this.preload();
    }
  }

  playBgm(mode: 'town' | 'alert'): void {
    if (this.currentBgm === mode) return;
    this.currentBgm = mode;
    const url = mode === 'alert' ? AUDIO_URLS.bgm_alert : AUDIO_URLS.bgm_town;
    this.audio.playBgm(url, {
      loop: true,
      fadeMs: 600,
    });
  }

  stopBgm(): void {
    this.currentBgm = null;
    this.audio.stopBgm();
  }

  playSfx(key: SfxKey): void {
    const url = AUDIO_URLS[`sfx_${key}` as keyof typeof AUDIO_URLS];
    this.audio.playSfx(url);
  }

  playSuddenAlarm(): void {
    this.audio.playSfx(AUDIO_URLS.sfx_warning, { volume: 1.0, rate: 1.08 });
    window.setTimeout(() => {
      if (!this.audio.isMuted()) {
        this.audio.playSfx(AUDIO_URLS.sfx_alert, { volume: 0.9, rate: 1.18 });
      }
    }, 220);
  }

  toggleMute(): boolean {
    this.audio.toggleMute();
    return this.audio.isMuted();
  }

  isMuted(): boolean {
    return this.audio.isMuted();
  }
}
