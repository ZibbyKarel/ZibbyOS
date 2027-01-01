import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { EntityRunListTestId } from "./EntityRunList";
import { RunReviewPasses, RunReviewPassesTestId } from "./RunReviewPasses";

const passes = [
  {
    runId: "wr_p1",
    taskId: "p1",
    status: "done" as const,
    state: "pushed" as const,
    startedAt: "2027-01-01T00:00:00.000Z",
  },
  {
    runId: "wr_p2",
    taskId: "p2",
    status: "awaiting-approval" as const,
    state: "awaiting-approval" as const,
    startedAt: "2027-01-02T00:00:00.000Z",
  },
];

describe("RunReviewPasses", () => {
  it("lists passes with their state and opens one on click", async () => {
    const onOpen = vi.fn();
    render(<RunReviewPasses onOpen={onOpen} passes={passes} />);
    expect(screen.getByText("Zpracování komentářů 1")).toBeInTheDocument();
    expect(screen.getByText("Pushnuto")).toBeInTheDocument();
    expect(screen.getByText("Čeká na schválení")).toBeInTheDocument();
    // Newest first: the second pass leads the list.
    await userEvent.click(screen.getAllByTestId(EntityRunListTestId.Row)[0] as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith("wr_p2");
  });

  it("renders nothing for no passes", () => {
    render(<RunReviewPasses onOpen={vi.fn()} passes={[]} />);
    expect(screen.queryByTestId(RunReviewPassesTestId.Root)).not.toBeInTheDocument();
  });
});
