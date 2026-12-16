/**
 * Drops ZIBBY (recipes) skills that an installed marketplace plugin already ships — the
 * recipes repo is also a marketplace, so every skill exists twice (`seo` and `zibby:seo`).
 * The marketplace copy is the primary one; match is the bare skill name after `plugin:`.
 */
export function withoutMarketplaceCopies<T extends { id: string; source?: unknown }>(
  local: readonly T[],
  marketplace: readonly { id: string }[],
): T[] {
  const bare = new Set(marketplace.map((m) => m.id.slice(m.id.indexOf(":") + 1)));
  return local.filter((s) => s.source || !bare.has(s.id));
}
