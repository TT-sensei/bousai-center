// 記録は端末内（localStorage）だけに保存し、外部へ送信しない。
export async function loadState<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}
export async function saveState(key: string, value: unknown): Promise<void> {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 保存できなくても続行 */ }
}
