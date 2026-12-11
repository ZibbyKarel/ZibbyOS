import type { InboxPr } from "@zibby/contracts";
import { RowRevealTestId } from "@zibby/design-system";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, within } from "../../../test/render";
import { PrRow, PrRowTestId } from "./PrRow";

vi.mock("../mutations", () => ({
  useReviewInboxPrMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useRebaseInboxPrMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useAddressInboxPrCommentsMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useFixInboxPrCiMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateInboxPrStackMutation: () => ({ mutate: vi.fn(), isPending: false, isSuccess: false }),
}));
vi.mock("../../projects/mutations", () => ({
  useMergeProjectPrMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));

const PR: InboxPr = {
  source: "github",
  number: 4,
  title: "PR 4",
  url: "https://github.com/acme/api/pull/4",
  repo: "acme/api",
  author: "kim",
  createdAt: "2026-01-01T00:00:00.000Z",
  draft: false,
  ci: "passing",
  review: "none",
  mergeable: true,
  bucket: "to-review",
  blocker: "awaiting-review",
  section: "needs-your-review",
  projectId: "api",
};

function actions(pr: InboxPr, focused = false) {
  renderWithProviders(
    <PrRow baseLabel="main" focused={focused} now={0} onSelect={vi.fn()} pr={pr} waits={[]} />,
  );
  return within(screen.getByTestId(PrRowTestId.Actions)).getByTestId(RowRevealTestId.Actions);
}

describe("PrRow action reveal", () => {
  it("hides the actions of an unselected row until hover / focus", () => {
    expect(actions(PR)).not.toHaveAttribute("data-revealed");
  });

  it("always shows them on the selected row", () => {
    expect(actions(PR, true)).toHaveAttribute("data-revealed", "true");
  });

  it("always shows them while a ZIBBY run reports in the row", () => {
    const running = { ...PR, codeReview: { taskId: "t1", state: "running" as const } };
    expect(actions(running)).toHaveAttribute("data-revealed", "true");
  });
});
