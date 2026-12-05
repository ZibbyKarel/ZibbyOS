const pad = (n: number) => String(n).padStart(2, "0");

/** Elapsed time since an ISO timestamp as `m:ss` (`h:mm:ss` from an hour on); never negative. */
export function formatElapsed(since: string, now: Date): string {
  const start = Date.parse(since);
  const seconds = Number.isNaN(start) ? 0 : Math.max(0, Math.floor((now.getTime() - start) / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
