/** Deterministic "same task?" matcher for TODO notes (no LLM). */
export const TEXT_MATCH = 0.6;
export const THREAD_MATCH = 0.4;

const STOP = new Set(
  "a i o u v s z k na do od po pro se si je to ze ve za the and with".split(" "),
);

export function todoTokens(text: string): Set<string> {
  const norm = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\(do \d{4}-\d{2}-\d{2}\)\s*$/, "");
  const out = new Set<string>();
  for (const t of norm.split(/[^a-z0-9]+/)) {
    if (t.length >= 2 && !STOP.has(t)) out.add(t.slice(0, 5));
  }
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

export function slackThreadKey(url: string): string | undefined {
  const reply = /[?&]thread_ts=(\d+\.\d+)&cid=([A-Z0-9]+)/.exec(url);
  if (reply) return `${reply[2]}:${reply[1]}`;
  const m = /\/archives\/([A-Z0-9]+)\/p(\d{7,})/.exec(url);
  const c = m?.[1];
  const d = m?.[2];
  return c && d ? `${c}:${d.slice(0, -6)}.${d.slice(-6)}` : undefined;
}

type Candidate = { text: string; urls: string[] };

export function isSameTask(a: Candidate, b: Candidate): boolean {
  const j = jaccard(todoTokens(a.text), todoTokens(b.text));
  if (j >= TEXT_MATCH) return true;
  if (j < THREAD_MATCH) return false;
  const keys = new Set(a.urls.map(slackThreadKey).filter((k) => k !== undefined));
  return b.urls.some((u) => {
    const k = slackThreadKey(u);
    return k !== undefined && keys.has(k);
  });
}
