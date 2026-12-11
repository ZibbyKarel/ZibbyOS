import { PatternCardTestId } from "@zibby/design-system";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen } from "../../../test/render";
import type { ScopedReviewRule } from "../queries";
import { PatternsScreen } from "./PatternsScreen";

const promote = vi.fn();
const rule = (id: string, over: Partial<ScopedReviewRule>): ScopedReviewRule => ({
  id,
  scope: "project",
  scopeKey: "api",
  rule: `Rule ${id}`,
  status: "active",
  occurrences: [
    {
      commentId: "rc-1",
      prUrl: "https://github.com/acme/api/pull/12",
      commentUrl: "https://github.com/acme/api/pull/12#c1",
      author: "kim",
      at: "2026-01-01T00:00:00.000Z",
      excerpt: "x",
    },
  ],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});
const RULES = [
  rule("rr-a", {}),
  rule("rr-b", { scope: "global", scopeKey: "_global" }),
  rule("rr-c", { status: "proposed" }),
];

vi.mock("../../projects", () => ({ useProjectsQuery: () => ({ data: [{ id: "api" }] }) }));
vi.mock("../queries", () => ({
  useReviewRulesAllScopesQuery: () => ({
    data: RULES,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("../mutations", () => ({
  usePromoteReviewRuleMutation: () => ({ mutate: promote }),
}));

describe("PatternsScreen", () => {
  it("lists every pattern with its PR refs, the promote action only on a waiting one", () => {
    renderWithProviders(<PatternsScreen />);
    expect(screen.getAllByTestId(PatternCardTestId.Root)).toHaveLength(3);
    expect(screen.getAllByTestId(PatternCardTestId.Refs)[0]).toHaveTextContent("#12");
    expect(screen.getAllByTestId(PatternCardTestId.RefLink)[0]).toHaveAttribute(
      "href",
      "https://github.com/acme/api/pull/12",
    );
    expect(screen.getAllByTestId(PatternCardTestId.Accept)).toHaveLength(1);
    fireEvent.click(screen.getByTestId(PatternCardTestId.Accept));
    expect(promote).toHaveBeenCalledWith({
      params: { projectId: "api", ruleId: "rr-a" },
      body: {},
    });
  });

  it("filters by the chips, each carrying its count", () => {
    renderWithProviders(<PatternsScreen />);
    expect(screen.getByTestId("patterns-filter-all")).toHaveTextContent("3");
    fireEvent.click(screen.getByTestId("patterns-filter-waiting"));
    expect(screen.getAllByTestId(PatternCardTestId.Rule).map((r) => r.textContent)).toEqual([
      "Rule rr-a",
    ]);
    expect(screen.getAllByTestId(PatternCardTestId.Status)[0]?.textContent).toBe("důkaz");
    fireEvent.click(screen.getByTestId("patterns-filter-accepted"));
    expect(screen.getAllByTestId(PatternCardTestId.Rule).map((r) => r.textContent)).toEqual([
      "Rule rr-b",
    ]);
  });
});
