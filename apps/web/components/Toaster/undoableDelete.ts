"use client";

import { type QueryClient, hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

/** How long the "Deleted … · Undo" pill stays before the delete is committed (design: 5 s). */
export const UNDO_DELETE_MS = 5000;

/** The one delete waiting for its undo window, as the Toaster renders it. */
export interface PendingDelete {
  key: number;
  message: string;
}

interface Entry extends PendingDelete {
  commit: () => Promise<unknown>;
  settle: (committed: boolean) => void;
}

let pending: Entry | null = null;
let nextKey = 1;
const listeners = new Set<() => void>();

function take(): Entry | null {
  const p = pending;
  if (!p) return null;
  pending = null;
  window.removeEventListener("pagehide", flushPendingDelete);
  window.removeEventListener("beforeunload", flushPendingDelete);
  for (const l of listeners) l();
  return p;
}

/**
 * Send the pending DELETE now (toast expired / closed, a second delete started, the page
 * is going away, the Toaster unmounts). A failed commit puts the row back; the error
 * itself is toasted by the `MutationCache` (operator-token copy on a 401).
 */
export function flushPendingDelete(): void {
  const p = take();
  if (!p) return;
  p.commit().then(
    () => p.settle(true),
    () => p.settle(false),
  );
}

/** Undo: nothing was sent, so only the hidden row comes back. */
export function undoPendingDelete(): void {
  take()?.settle(false);
}

/**
 * Light delete with undo — a DEFERRED commit, never delete-then-recreate. `hide` removes
 * the row from the UI at once and returns the settle callback (`committed=false` restores).
 * `commit` must be the real DELETE, sent with `keepalive` so it survives a page unload.
 */
export function startUndoableDelete(entry: {
  message: string;
  commit: () => Promise<unknown>;
  hide: () => (committed: boolean) => void;
}): void {
  flushPendingDelete();
  pending = { key: nextKey++, message: entry.message, commit: entry.commit, settle: entry.hide() };
  window.addEventListener("pagehide", flushPendingDelete);
  window.addEventListener("beforeunload", flushPendingDelete);
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The delete currently inside its undo window, or `null`. */
export function usePendingDelete(): PendingDelete | null {
  return useSyncExternalStore(
    subscribe,
    () => pending,
    () => null,
  );
}

type ListResponse = { body?: unknown };
const isRow = (id: string) => (row: unknown) =>
  typeof row === "object" && row !== null && (row as { id?: unknown }).id === id;

/**
 * Optimistically hide row `id` from the cached ts-rest list response (`{ status, body: [] }`)
 * under `queryKey`, and keep it hidden if the list refetches meanwhile. The returned settle
 * restores the snapshot when the delete did not happen, then refetches either way.
 */
export function hideListRow(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  id: string,
): (committed: boolean) => void {
  const before = queryClient.getQueryData<ListResponse>(queryKey);
  const strip = () =>
    queryClient.setQueryData<ListResponse>(queryKey, (old) => {
      // `undefined` = no change and no cache event, so the subscription below cannot loop.
      if (!old || !Array.isArray(old.body) || !old.body.some(isRow(id))) return undefined;
      return { ...old, body: old.body.filter((row) => !isRow(id)(row)) };
    });
  strip();
  const hash = hashKey(queryKey);
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "success" &&
      event.query.queryHash === hash
    ) {
      strip();
    }
  });
  return (committed) => {
    unsubscribe();
    if (!committed && before !== undefined) queryClient.setQueryData(queryKey, before);
    void queryClient.invalidateQueries({ queryKey });
  };
}

/**
 * `remove({ id, listKey, message, commit })` — the light-delete call site's one entry point:
 * hides the row from the `listKey` list, shows the undo pill and defers `commit`.
 */
export function useUndoableDelete() {
  const queryClient = useQueryClient();
  return useCallback(
    (opts: {
      id: string;
      listKey: readonly unknown[];
      message: string;
      commit: () => Promise<unknown>;
    }) =>
      startUndoableDelete({
        message: opts.message,
        commit: opts.commit,
        hide: () => hideListRow(queryClient, opts.listKey, opts.id),
      }),
    [queryClient],
  );
}
