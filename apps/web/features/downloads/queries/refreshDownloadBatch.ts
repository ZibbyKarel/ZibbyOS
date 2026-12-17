import type { QueryClient } from "@tanstack/react-query";
import { type DownloadBatch, DownloadBatchSchema } from "@zibby/contracts";
import { API_URL } from "../../../state/api";
import { getDownloadBatchQueryKey, getDownloadBatchesQueryKey } from "./keys";

interface Cached {
  status: number;
  body: unknown;
}

/** Put `batch` into a cached list of batches (newest first), replacing the one with its id. */
function upsert(list: readonly DownloadBatch[], batch: DownloadBatch): DownloadBatch[] {
  return [batch, ...list.filter((b) => b.id !== batch.id)].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

/**
 * A download changed: fetch that one batch and write it into the caches, instead of refetching
 * the whole list on every progress event (the list holds every batch with all its items). The
 * list and the single-batch entry are only touched when they are already cached; anything
 * unexpected falls back to invalidating them.
 */
export async function refreshDownloadBatch(qc: QueryClient, id: string): Promise<void> {
  const refetchAll = () => {
    void qc.invalidateQueries({ queryKey: getDownloadBatchesQueryKey() });
    void qc.invalidateQueries({ queryKey: getDownloadBatchQueryKey(id) });
  };
  try {
    const res = await fetch(`${API_URL}/api/downloads/batches/${encodeURIComponent(id)}`, {
      credentials: "include",
      headers: { accept: "application/json" },
    });
    const parsed = res.ok ? DownloadBatchSchema.safeParse(await res.json()) : null;
    if (!parsed?.success) return refetchAll();
    const batch = parsed.data;
    qc.setQueryData<Cached>(getDownloadBatchQueryKey(id), (old) =>
      old ? { ...old, status: 200, body: batch } : old,
    );
    qc.setQueryData<Cached>(getDownloadBatchesQueryKey(), (old) => {
      const list = DownloadBatchSchema.array().safeParse(old?.body);
      return old && list.success ? { ...old, body: upsert(list.data, batch) } : old;
    });
  } catch {
    refetchAll();
  }
}
