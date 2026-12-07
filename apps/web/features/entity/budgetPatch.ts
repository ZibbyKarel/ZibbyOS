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
  // Same parsing as the create forms (`CompanyBasicsPanel` toPositiveInt / toPositiveFloat).
  const n = kind === "int" ? Number.parseInt(raw.trim(), 10) : Number.parseFloat(raw.trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  return { ...next, [key]: n };
}
