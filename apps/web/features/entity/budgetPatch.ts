/**
 * One budget cap edited in place. Storage `update()`s merge shallowly, so a cap
 * edit must send the whole merged `budget` — a one-key object would wipe the
 * sibling caps. Returns the new budget; blank deletes the key; an invalid or
 * non-positive value returns `null` (revert, don't save).
 */
export function withCap<B extends Record<string, number | undefined>>(
  budget: B | undefined,
  key: keyof B & string,
  raw: string,
  kind: "int" | "usd",
): B | null {
  const next = { ...budget } as B;
  if (!raw.trim()) {
    delete next[key];
    return next;
  }
  // Strict: the whole value must be a number ("12abc" / "1.9" runs are rejected, not truncated).
  const trimmed = raw.trim();
  if (!(kind === "int" ? /^\d+$/ : /^\d+(\.\d+)?$/).test(trimmed)) return null;
  const n = Number(trimmed);
  if (n <= 0) return null;
  return { ...next, [key]: n };
}
