import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MemoryGraph } from "@zibby/contracts";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBrainData } from "./useBrainData";

interface Res {
  data: unknown;
  isPending: boolean;
  isError: boolean;
  isFetching?: boolean;
}

const state: { vault: Res; kb: Res; digest: Res } = {
  vault: { data: undefined, isPending: false, isError: false },
  kb: { data: undefined, isPending: false, isError: false },
  digest: { data: undefined, isPending: false, isError: false },
};
const teams = [{ id: "t1", name: "Team", knowledgeBase: true }];

// Every call hands back fresh result objects (as `useQuery`/`combine` do), with the same `data`.
vi.mock("../queries", () => ({
  getTeamKbGraphQueryKey: (id: string) => ["teams", id, "kb", "graph"],
  useMemoryGraphQuery: () => ({ ...state.vault, refetch: () => Promise.resolve() }),
  useTeamKbGraphsQuery: (ids: readonly string[]) => ids.map(() => ({ ...state.kb })),
  useTeamKbDigestsQuery: (ids: readonly string[]) => ids.map(() => ({ ...state.digest })),
}));
vi.mock("../../teams/queries", () => ({
  useTeamsQuery: () => ({ data: teams }),
}));

const graphOf = (...ids: string[]): MemoryGraph =>
  ({
    nodes: ids.map((id) => ({ id, label: id, tier: "fact" })),
    edges: [],
  }) as unknown as MemoryGraph;

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

describe("useBrainData", () => {
  beforeEach(() => {
    state.vault = { data: graphOf("a", "b"), isPending: false, isError: false, isFetching: false };
    state.kb = { data: graphOf("k"), isPending: false, isError: false };
    state.digest = { data: { questions: [] }, isPending: false, isError: false };
  });

  it("keeps the same graph across a re-render with unchanged data", () => {
    const { result, rerender } = renderHook(() => useBrainData(), { wrapper });
    const before = result.current.graph;
    rerender();
    expect(result.current.graph).toBe(before);
  });

  it("keeps graph identity when only fetch state flips", () => {
    const { result, rerender } = renderHook(() => useBrainData(), { wrapper });
    const before = result.current.graph;
    state.vault = { ...state.vault, isFetching: true };
    rerender();
    expect(result.current.graph).toBe(before);
  });

  it("rebuilds when vault data changes", () => {
    const { result, rerender } = renderHook(() => useBrainData(), { wrapper });
    const before = result.current.graph;
    state.vault = { ...state.vault, data: graphOf("a", "b", "c") };
    rerender();
    expect(result.current.graph).not.toBe(before);
    expect(result.current.graph.nodes.some((n) => n.id === "vault:c")).toBe(true);
  });

  it("a source going failed updates sources but not graph", () => {
    const { result, rerender } = renderHook(() => useBrainData(), { wrapper });
    const before = result.current.graph;
    expect(result.current.sources[1]?.state).toBe("ready");
    state.kb = { ...state.kb, isError: true };
    rerender();
    expect(result.current.sources[1]?.state).toBe("failed");
    expect(result.current.graph).toBe(before);
  });
});
