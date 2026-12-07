"use client";

import { useMemo, useState } from "react";
import type { MemoryGraph, TeamKbDigest } from "@zibby/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useTeamsQuery } from "../../teams/queries";
import {
  type BrainGraphData,
  type BrainSource,
  VAULT_SOURCE_ID,
  brainId,
  buildBrainGraph,
} from "../brainModel";
import {
  getTeamKbGraphQueryKey,
  useMemoryGraphQuery,
  useTeamKbDigestsQuery,
  useTeamKbGraphsQuery,
} from "../queries";

export type SourceLoadState = "loading" | "ready" | "failed";

export interface BrainSourceInfo extends BrainSource {
  state: SourceLoadState;
  notes: number;
  retry: () => void;
}

export interface OpenQuestion {
  teamId: string;
  teamName: string;
  text: string;
  noteId: string;
  noteTitle: string;
}

export interface BrainData {
  graph: BrainGraphData;
  sources: BrainSourceInfo[];
  openQuestions: OpenQuestion[];
  /** Nothing has loaded yet and at least one source is still loading. */
  isLoading: boolean;
  /** Every source is settled and there are no notes at all. */
  isEmpty: boolean;
}

/**
 * The unified brain, assembled client-side: the vault graph plus every registered team KB graph
 * (fan-out over the existing per-source endpoints), merged by `buildBrainGraph`, with the KBs'
 * digest questions flagged on their notes. A failed source keeps its row (state `failed`) and
 * simply contributes no notes — the rest of the brain still renders.
 */
export function useBrainData(): BrainData {
  const qc = useQueryClient();
  const teams = useTeamsQuery();
  const vault = useMemoryGraphQuery();
  const kbTeams = useMemo(() => (teams.data ?? []).filter((t) => t.knowledgeBase), [teams.data]);
  const ids = useMemo(() => kbTeams.map((t) => t.id), [kbTeams]);
  const graphs = useTeamKbGraphsQuery(ids);
  const digests = useTeamKbDigestsQuery(ids);

  // `vault` is a fresh `useQuery` result and the `combine` arrays are rebuilt on any fetch-state
  // flip, so the graph memo keys on data only; the load-state memo keys on the flags.
  const vaultData = vault.data;
  const graphData = useShallowStable(graphs.map((g) => g.data));
  const digestData = useShallowStable(digests.map((d) => d.data));
  const pending = useShallowStable(graphs.map((g) => g.isPending));
  const failed = useShallowStable(graphs.map((g) => g.isError));

  const { graph, openQuestions } = useMemo(() => {
    const openQuestions: OpenQuestion[] = [];
    kbTeams.forEach((team, i) => {
      for (const q of (digestData[i] as TeamKbDigest | undefined)?.questions ?? [])
        openQuestions.push({
          teamId: team.id,
          teamName: team.name,
          text: q.text,
          noteId: q.noteId,
          noteTitle: q.noteTitle,
        });
    });
    const openIds = new Set(openQuestions.map((q) => brainId(q.teamId, q.noteId)));

    const graph = buildBrainGraph({
      vault: vaultData,
      kbs: kbTeams.map((t, i) => ({
        teamId: t.id,
        name: t.name,
        graph: graphData[i] as MemoryGraph | undefined,
      })),
      openIds,
    });
    return { graph, openQuestions };
  }, [kbTeams, vaultData, graphData, digestData]);

  const { isPending: vaultPending, isError: vaultFailed, refetch: refetchVault } = vault;
  return useMemo(() => {
    const count = (sourceId: string) => graph.nodes.filter((n) => n.sourceId === sourceId).length;
    const stateOf = (
      isPending: boolean | undefined,
      isError: boolean | undefined,
    ): SourceLoadState => (isPending !== false ? "loading" : isError ? "failed" : "ready");

    const sources: BrainSourceInfo[] = [
      {
        id: VAULT_SOURCE_ID,
        kind: "vault",
        name: "ZibbyOS",
        state: stateOf(vaultPending, vaultFailed),
        notes: count(VAULT_SOURCE_ID),
        retry: () => void refetchVault(),
      },
      ...kbTeams.map((t, i) => ({
        id: t.id,
        kind: "kb" as const,
        name: t.name,
        state: stateOf(pending[i], failed[i]),
        notes: count(t.id),
        retry: () => void qc.refetchQueries({ queryKey: getTeamKbGraphQueryKey(t.id) }),
      })),
    ];
    const noteCount = graph.nodes.filter((n) => !n.hub).length;
    const loading = sources.some((s) => s.state === "loading");
    return {
      graph,
      sources,
      openQuestions,
      isLoading: noteCount === 0 && loading,
      isEmpty: noteCount === 0 && !loading && sources.every((s) => s.state === "ready"),
    };
  }, [graph, openQuestions, kbTeams, vaultPending, vaultFailed, refetchVault, pending, failed, qc]);
}

/**
 * The previous array while `items` is shallow-equal to it, so it can sit in a deps list. Uses the
 * "adjust state during render" pattern (refs can't be read during render).
 */
function useShallowStable<T>(items: readonly T[]): readonly T[] {
  const [prev, setPrev] = useState(items);
  if (prev.length === items.length && prev.every((v, i) => Object.is(v, items[i]))) return prev;
  setPrev(items);
  return items;
}
