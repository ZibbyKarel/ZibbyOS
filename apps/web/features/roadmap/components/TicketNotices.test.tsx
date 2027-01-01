import type { RoadmapItem } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { TicketNotices, TicketNoticesTestId } from "./TicketNotices";

const HOSTILE = "<img src=x onerror=alert(1)> **bold**";

function item(partial: Partial<RoadmapItem>): RoadmapItem {
  return {
    id: "t1",
    projectId: "proj-1",
    level: "task",
    name: "t1",
    description: "",
    source: { kind: "manual" },
    attachments: [],
    dependsOn: [],
    dependsOnFromSource: [],
    lifecycle: "triage",
    runs: [],
    syncNotes: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...partial,
  };
}

describe("TicketNotices", () => {
  it("links a goal-owned item to its goal", () => {
    render(<TicketNotices item={item({ lifecycle: "todo", goalId: "g1" })} />);
    const link = screen.getByTestId(TicketNoticesTestId.Goal);
    expect(link).toHaveAttribute("href", "/work/goals/g1");
    expect(link).toHaveTextContent("Řídí cíl");
  });

  it("says an agent filed it, with links to the run and the origin ticket", () => {
    render(
      <TicketNotices
        item={item({ discoveredFrom: { runId: "r1", taskId: "k1", itemId: "t0" } })}
      />,
    );
    expect(screen.getByTestId(TicketNoticesTestId.Run)).toHaveAttribute(
      "href",
      "/activity/runs/r1",
    );
    expect(screen.getByTestId(TicketNoticesTestId.Origin)).toHaveAttribute(
      "href",
      "/dashboard/inbox/issues/proj-1/t0",
    );
  });

  it("shows the planner's reason and a failed run's requested change as plain text", () => {
    const at = "2026-07-02T00:00:00.000Z";
    const triage = render(
      <TicketNotices
        item={item({
          triageRecommendation: { decision: "reject", reason: HOSTILE, goalId: "g", at },
        })}
      />,
    );
    expect(screen.getByTestId(TicketNoticesTestId.Recommendation)).toHaveTextContent(HOSTILE);
    triage.unmount();
    const { container } = render(
      <TicketNotices
        item={item({
          lifecycle: "failed",
          requestedChange: { change: "wont-do", reason: HOSTILE, runId: "r1", taskId: "k1", at },
        })}
      />,
    );
    expect(screen.getByTestId(TicketNoticesTestId.RequestedChange)).toHaveTextContent(HOSTILE);
    expect(container.querySelector("img")).toBeNull();
  });

  it("says why the planner could not accept the ticket itself", () => {
    render(
      <TicketNotices
        item={item({
          triageRecommendation: {
            decision: "accept",
            reason: "real",
            heldBy: "truncated",
            goalId: "g",
            at: "2026-07-02T00:00:00.000Z",
          },
        })}
      />,
    );
    expect(screen.getByTestId(TicketNoticesTestId.HeldBy)).toBeInTheDocument();
  });

  it("is silent for an ordinary ticket", () => {
    render(<TicketNotices item={item({ lifecycle: "todo" })} />);
    expect(screen.queryByTestId(TicketNoticesTestId.Root)).not.toBeInTheDocument();
  });
});
