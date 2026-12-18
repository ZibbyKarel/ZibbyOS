/**
 * Order arithmetic for the link collector. The server keeps every package contiguous (a package sits at its
 * first link), so the UI always computes the full new id order and sends it whole to `reorder`.
 */
interface Ordered {
  id: string;
  packageId?: string | undefined;
}

/** Top-level blocks in displayed order: a loose link alone, a package as all its links. */
export function blocksOf(entries: readonly Ordered[]): string[][] {
  const blocks: string[][] = [];
  let last: string | undefined;
  for (const e of entries) {
    const current = blocks.at(-1);
    if (e.packageId && e.packageId === last && current) current.push(e.id);
    else blocks.push([e.id]);
    last = e.packageId;
  }
  return blocks;
}

/**
 * The picked links as drag blocks, in displayed order: a package whose every link is picked stays one
 * block; any other picked link (loose, or from a package picked only in part) is a block of its own.
 */
export function selectedBlocks(
  entries: readonly Ordered[],
  picked: ReadonlySet<string>,
): { ids: string[]; packageId?: string }[] {
  const packageOf = new Map(entries.map((e) => [e.id, e.packageId]));
  return blocksOf(entries).flatMap((block) => {
    const ids = block.filter((id) => picked.has(id));
    const packageId = packageOf.get(block[0] ?? "");
    return packageId && ids.length === block.length
      ? [{ ids, packageId }]
      : ids.map((id) => ({ ids: [id] }));
  });
}

/** The full order with `moved` (kept in displayed order) placed just before `beforeId`; `null` = no change. */
export function dropBefore(
  entries: readonly Ordered[],
  moved: readonly string[],
  beforeId: string,
): string[] | null {
  const set = new Set(moved);
  if (set.has(beforeId)) return null;
  const ids = entries.map((e) => e.id);
  const rest = ids.filter((id) => !set.has(id));
  const at = rest.indexOf(beforeId);
  if (at === -1) return null;
  return [...rest.slice(0, at), ...ids.filter((id) => set.has(id)), ...rest.slice(at)];
}

/**
 * The full order after moving `id` one step (`-1` up, `1` down): a packaged link swaps with its neighbour in
 * the package, a loose link steps over a whole block. `null` when it is already at that edge.
 */
export function stepOrder(entries: readonly Ordered[], id: string, dir: -1 | 1): string[] | null {
  const blocks = blocksOf(entries);
  const b = blocks.findIndex((block) => block.includes(id));
  const block = blocks[b];
  if (!block) return null;
  const inPackage = entries.find((e) => e.id === id)?.packageId !== undefined;
  if (!inPackage) return swap(blocks, b, b + dir)?.flat() ?? null;
  const inside = swap(block, block.indexOf(id), block.indexOf(id) + dir);
  return inside ? blocks.flatMap((other, k) => (k === b ? inside : other)) : null;
}

function swap<T>(list: readonly T[], i: number, j: number): T[] | null {
  const a = list[i];
  const z = list[j];
  if (a === undefined || z === undefined) return null;
  const next = [...list];
  next[i] = z;
  next[j] = a;
  return next;
}
