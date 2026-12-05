/**
 * A minimal 5-field cron matcher (min hour dom month dow) evaluated against a
 * given instant in a target timezone. Supports a wildcard, step values (e.g.
 * every-n), ranges (a-b), and comma lists (a,b). Deliberately tiny — the daemon
 * ticks once a minute, so this only answers "does now match?", not "next run?".
 */
const FIELD_BOUNDS: Array<[min: number, max: number]> = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // day of month
  [1, 12], // month
  [0, 6], // day of week (0 = Sunday)
];

export function matchesCron(expr: string, date: Date, timeZone = "Europe/Prague"): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const parts = zonedParts(date, timeZone);
  const values = [parts.minute, parts.hour, parts.day, parts.month, parts.weekday];
  for (let i = 0; i < 5; i++) {
    const field = fields[i];
    const value = values[i];
    const bounds = FIELD_BOUNDS[i];
    if (field === undefined || value === undefined || bounds === undefined) return false;
    if (!matchField(field, value, bounds)) return false;
  }
  return true;
}

const MINUTE_MS = 60_000;
/** Default cap on how far back {@link latestMatchBetween} scans (bounded cost). */
const DEFAULT_MAX_LOOKBACK_MS = 7 * 24 * 60 * MINUTE_MS;

/**
 * The latest whole-minute instant `m` with `after < m <= upTo` that matches `expr`, or
 * null. The window is clipped to `maxLookbackMs` (default 7 days) so the scan stays cheap.
 */
export function latestMatchBetween(
  expr: string,
  after: Date,
  upTo: Date,
  opts: { timeZone?: string; maxLookbackMs?: number } = {},
): Date | null {
  const floor = Math.max(
    after.getTime(),
    upTo.getTime() - (opts.maxLookbackMs ?? DEFAULT_MAX_LOOKBACK_MS),
  );
  for (let ms = Math.floor(upTo.getTime() / MINUTE_MS) * MINUTE_MS; ms > floor; ms -= MINUTE_MS) {
    if (matchesCron(expr, new Date(ms), opts.timeZone)) return new Date(ms);
  }
  return null;
}

function matchField(field: string, value: number, [lo, hi]: [number, number]): boolean {
  return field.split(",").some((part) => matchAtom(part, value, lo, hi));
}

function matchAtom(part: string, value: number, lo: number, hi: number): boolean {
  let step = 1;
  let range = part;
  const slash = part.indexOf("/");
  if (slash >= 0) {
    step = Number(part.slice(slash + 1));
    range = part.slice(0, slash);
    if (!Number.isInteger(step) || step < 1) return false;
  }

  let start = lo;
  let end = hi;
  if (range !== "*") {
    const dash = range.indexOf("-");
    if (dash >= 0) {
      start = Number(range.slice(0, dash));
      end = Number(range.slice(dash + 1));
    } else {
      start = end = Number(range);
    }
    if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
  }
  if (value < start || value > end) return false;
  return (value - start) % step === 0;
}

interface ZonedParts {
  minute: number;
  hour: number;
  day: number;
  month: number;
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The wall-clock fields of `date` in `timeZone`. */
function zonedParts(date: Date, timeZone: string): ZonedParts {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      minute: "2-digit",
      hour: "2-digit",
      day: "2-digit",
      month: "2-digit",
      weekday: "short",
    });
    formatters.set(timeZone, fmt);
  }
  const lookup: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) lookup[p.type] = p.value;
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return {
    minute: Number(lookup.minute),
    // "24" can appear for midnight in some environments; normalise to 0.
    hour: Number(lookup.hour) % 24,
    day: Number(lookup.day),
    month: Number(lookup.month),
    weekday: Math.max(0, weekdays.indexOf(lookup.weekday ?? "Sun")),
  };
}
