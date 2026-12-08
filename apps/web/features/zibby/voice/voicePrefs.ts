export type ZibbyVoiceMode = "ptt" | "handsfree";

export const ZIBBY_VOICE_MODE_KEY = "zibby.voice.mode";
export const ZIBBY_VOICE_MUTED_KEY = "zibby.voice.muted";
export const ZIBBY_VOICE_PAUSE_KEY = "zibby.voice.pauseMs";

/** Hands-free: silence after speech that sends the utterance (default, slider range below). */
export const DEFAULT_HANDSFREE_PAUSE_MS = 1500;
export const MIN_HANDSFREE_PAUSE_MS = 500;
export const MAX_HANDSFREE_PAUSE_MS = 10_000;
export const HANDSFREE_PAUSE_STEP_MS = 500;
const PAUSE_EVENT = "zibby:voice-pause";

/** SSR-guarded read; storage that throws (private window) yields `null`. */
function read(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable — preference lasts for the session only */
  }
}

export function readStoredMode(): ZibbyVoiceMode {
  return read(ZIBBY_VOICE_MODE_KEY) === "handsfree" ? "handsfree" : "ptt";
}
export function writeStoredMode(mode: ZibbyVoiceMode): void {
  write(ZIBBY_VOICE_MODE_KEY, mode);
}
export function readStoredMuted(): boolean {
  return read(ZIBBY_VOICE_MUTED_KEY) === "true";
}
export function writeStoredMuted(muted: boolean): void {
  write(ZIBBY_VOICE_MUTED_KEY, String(muted));
}

/** The hands-free send-after-pause (ms); missing / out-of-range storage falls back to the default. */
export function readStoredPauseMs(): number {
  const n = Number(read(ZIBBY_VOICE_PAUSE_KEY));
  return n >= MIN_HANDSFREE_PAUSE_MS && n <= MAX_HANDSFREE_PAUSE_MS
    ? n
    : DEFAULT_HANDSFREE_PAUSE_MS;
}
export function writeStoredPauseMs(ms: number): void {
  write(ZIBBY_VOICE_PAUSE_KEY, String(ms));
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PAUSE_EVENT));
}
/** `useSyncExternalStore` subscription: same-tab writes (custom event) and other tabs (`storage`). */
export function subscribePauseMs(onChange: () => void): () => void {
  window.addEventListener(PAUSE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(PAUSE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}
