// 自前の音声再生（外部サービス不使用）。音源が読めなければ無音で続行する。
export interface AudioManager {
  load(urls: Record<string, string>): Promise<void>;
  unlock(): Promise<void>;
  playBgm(url: string, opts?: { loop?: boolean; fadeMs?: number }): void;
  stopBgm(): void;
  playSfx(url: string, opts?: { volume?: number; rate?: number }): void;
  toggleMute(): void;
  isMuted(): boolean;
}
export function createAudio(opts: { bgmVolume?: number; sfxVolume?: number; muteStorageKey?: string; defaultSfxMinGapMs?: number }): AudioManager {
  const bgmVol = opts.bgmVolume ?? 0.34, sfxVol = opts.sfxVolume ?? 0.65;
  let muted = false;
  try { muted = localStorage.getItem(opts.muteStorageKey || 'muted') === '1'; } catch {}
  let bgm: HTMLAudioElement | null = null;
  const lastPlay = new Map<string, number>();
  return {
    async load() {},
    async unlock() {},
    playBgm(url, o) {
      if (bgm && bgm.src.endsWith(url)) { if (!muted) void bgm.play().catch(() => {}); return; }
      this.stopBgm();
      bgm = new Audio(url); bgm.loop = o?.loop ?? true; bgm.volume = muted ? 0 : bgmVol;
      void bgm.play().catch(() => {});
    },
    stopBgm() { if (bgm) { bgm.pause(); bgm = null; } },
    playSfx(url, o) {
      if (muted) return;
      const now = Date.now(), gap = opts.defaultSfxMinGapMs ?? 50;
      if (now - (lastPlay.get(url) || 0) < gap) return;
      lastPlay.set(url, now);
      const a = new Audio(url); a.volume = Math.min(1, sfxVol * (o?.volume ?? 1)); a.playbackRate = o?.rate ?? 1;
      void a.play().catch(() => {});
    },
    toggleMute() {
      muted = !muted;
      try { localStorage.setItem(opts.muteStorageKey || 'muted', muted ? '1' : '0'); } catch {}
      if (bgm) bgm.volume = muted ? 0 : bgmVol;
    },
    isMuted() { return muted; },
  };
}
