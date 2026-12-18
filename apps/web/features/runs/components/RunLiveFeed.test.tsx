import { AccordionTestId } from "@zibby/design-system";
import { fireEvent } from "@testing-library/react";
import { renderWithProviders as render, screen } from "../../../test/render";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_STAGE_RUN_ID } from "../stagePhases";
import { useStageRunLogQuery } from "../queries/useStageRunLogQuery";
import type { RunView } from "../run";
import type { FeedItem } from "../runDetailModel";
import { RunFeedBannersTestId } from "./RunFeedBanners";
import { RunLiveFeed, RunLiveFeedTestId } from "./RunLiveFeed";

vi.mock("../../approvals", () => ({
  useApproveMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useRejectMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../queries/useStageRunLogQuery", () => ({
  useStageRunLogQuery: vi.fn(() => ({ data: { content: "Round one text." } })),
}));
vi.mock("./LoopDetailPanel", () => ({
  LoopDetailPanel: () => <div data-testid="loop-detail" />,
}));

const run: RunView = {
  runId: "delivery_42",
  kind: "workflow",
  owner: "delivery",
  status: "running",
  pct: null,
  title: "",
  prompt: "",
  project: "",
  startedAt: "2026-10-20T10:00:00Z",
  logBase: null,
};

const items: FeedItem[] = [
  {
    kind: "divider",
    phaseId: "p1",
    label: "01 PLANNER",
    stateKey: "done",
    meta: "01:42",
    state: "done",
  },
  {
    kind: "divider",
    phaseId: "p2",
    label: "02 CODER",
    stateKey: "running",
    meta: "01:05",
    state: "working",
  },
  {
    kind: "agent",
    phaseId: "p2",
    who: "coder",
    blocks: [
      { kind: "text", markdown: "Working on it" },
      { kind: "tools", lines: [{ id: "p2-0", ts: "01", text: "Read → ok" }] },
      { kind: "text", markdown: "Done reading" },
    ],
    live: true,
    rounds: [],
  },
  {
    kind: "you",
    id: "m1",
    to: "p2",
    at: "2026-10-20T10:01:00Z",
    text: "Use the new API",
    delivery: "delivered",
    deliveredPhaseId: "p2",
  },
  {
    kind: "you",
    id: "m2",
    to: "all",
    at: "2026-10-20T10:02:00Z",
    text: "Later",
    delivery: "undelivered",
  },
];

function renderFeed(over: Partial<RunView> = {}) {
  render(<RunLiveFeed items={items} run={{ ...run, ...over }} />);
}

describe("RunLiveFeed", () => {
  it("renders the items in order", () => {
    renderFeed();
    const ids = Array.from(
      screen.getByTestId(RunLiveFeedTestId.Root).querySelectorAll("[data-testid^='run-feed-']"),
    )
      .map((el) => el.getAttribute("data-testid"))
      .filter((id) => id !== RunLiveFeedTestId.Delivery);
    expect(ids).toEqual([RunLiveFeedTestId.Agent, RunLiveFeedTestId.You, RunLiveFeedTestId.You]);
  });

  it("renders tool calls inline between the agent's text, in their own panel", () => {
    renderFeed();
    const agent = screen.getByTestId(RunLiveFeedTestId.Agent);
    const tools = screen.getByTestId(RunLiveFeedTestId.Tools);
    expect(tools).toHaveTextContent("Read → ok");
    expect(tools).not.toHaveTextContent("Working on it");
    const text = agent.textContent ?? "";
    expect(text.indexOf("Working on it")).toBeLessThan(text.indexOf("Read → ok"));
    expect(text.indexOf("Read → ok")).toBeLessThan(text.indexOf("Done reading"));
  });

  it("captions delivery: delivered names the stage, undelivered says NOT DELIVERED", () => {
    renderFeed();
    const captions = screen.getAllByTestId(RunLiveFeedTestId.Delivery);
    expect(captions[0]).toHaveTextContent("Doručeno → 02 CODER");
    expect(captions[1]).toHaveTextContent("Nedoručeno");
  });

  it("never renders a banner itself — the run detail owns the one banner", () => {
    renderFeed({ status: "parked", parked: { phaseId: "p2", attempts: 2, failureFile: "/x" } });
    expect(screen.queryByTestId(RunFeedBannersTestId.Parked)).not.toBeInTheDocument();
  });

  it("a live round ends in a streaming cursor; a finished one does not", () => {
    const agent = (live: boolean): FeedItem => ({
      kind: "agent",
      phaseId: "p2",
      who: "coder",
      blocks: [{ kind: "text", markdown: "Working." }],
      live,
      rounds: [],
    });
    const { rerender } = render(<RunLiveFeed items={[agent(true)]} run={run} />);
    expect(screen.getByTestId(RunLiveFeedTestId.Streaming)).toBeInTheDocument();
    rerender(<RunLiveFeed items={[agent(false)]} run={run} />);
    expect(screen.queryByTestId(RunLiveFeedTestId.Streaming)).not.toBeInTheDocument();
  });

  it("a loop run renders the loop panel instead of items", () => {
    renderFeed({ kind: "loop" });
    expect(screen.getByTestId("loop-detail")).toBeInTheDocument();
    expect(screen.queryByTestId(RunLiveFeedTestId.Root)).not.toBeInTheDocument();
  });

  describe("focus mode", () => {
    it("hides tool lines behind a collapsed expander that shows them when opened", () => {
      render(<RunLiveFeed focus items={items} run={run} />);
      expect(screen.queryByText("Read → ok")).not.toBeInTheDocument();
      expect(screen.getByText("Working on it")).toBeInTheDocument();
      expect(screen.getByText("Done reading")).toBeInTheDocument();
      const summary = screen.getByTestId(AccordionTestId.Summary);
      expect(summary).toHaveTextContent("1 skrytý krok");
      fireEvent.click(summary);
      expect(screen.getByTestId(RunLiveFeedTestId.Hidden)).toHaveTextContent("Read → ok");
    });

    it.each([
      ["a tool-only agent", false],
      ["a raw gate phase", true],
    ])("leaves no empty bubble for %s, only the hidden count", (_, raw) => {
      const toolOnly: FeedItem = {
        kind: "agent",
        phaseId: "gate",
        who: "gate",
        blocks: [{ kind: "tools", lines: [{ id: "g-0", ts: "01", text: "pnpm test" }] }],
        live: false,
        rounds: [],
        raw,
      };
      render(<RunLiveFeed focus items={[toolOnly]} run={run} />);
      expect(screen.queryByTestId(RunLiveFeedTestId.Agent)).not.toBeInTheDocument();
      expect(screen.getByTestId(AccordionTestId.Summary)).toHaveTextContent("1 skrytý krok");
    });

    it("with focus off, tool lines render as before and there is no expander", () => {
      renderFeed();
      expect(screen.getByTestId(RunLiveFeedTestId.Tools)).toHaveTextContent("Read → ok");
      expect(screen.queryByTestId(RunLiveFeedTestId.Hidden)).not.toBeInTheDocument();
    });
  });

  describe("phase rounds", () => {
    const wfRun = { ...run, runId: "wf_1" };
    const roundsItem = (n: number): FeedItem => ({
      kind: "agent",
      phaseId: "illustrate",
      who: "illustrate",
      blocks: [{ kind: "text", markdown: "Latest text." }],
      live: false,
      rounds: Array.from({ length: n }, (_, i) => ({
        n: i + 1,
        stageRunId: `s${i + 1}`,
        live: false,
        state: "done" as const,
      })),
    });
    beforeEach(() => vi.mocked(useStageRunLogQuery).mockClear());

    it("shows one section per round with only the latest expanded", () => {
      render(<RunLiveFeed items={[roundsItem(2)]} run={wfRun} />);
      const summaries = screen.getAllByTestId(AccordionTestId.Summary);
      expect(summaries[0]).toHaveTextContent("Kolo 1");
      expect(summaries[1]).toHaveTextContent("Kolo 2");
      expect(summaries[1]).toHaveAttribute("aria-expanded", "true");
      expect(summaries[0]).toHaveAttribute("aria-expanded", "false");
      expect(screen.getByTestId(RunLiveFeedTestId.Round)).toHaveTextContent("Latest text.");
      expect(useStageRunLogQuery).not.toHaveBeenCalled();
    });

    it("opening an earlier round collapses the latest and fetches that round", () => {
      render(<RunLiveFeed items={[roundsItem(2)]} run={wfRun} />);
      const summaries = screen.getAllByTestId(AccordionTestId.Summary);
      fireEvent.click(summaries[0]!);
      expect(summaries[0]).toHaveAttribute("aria-expanded", "true");
      expect(summaries[1]).toHaveAttribute("aria-expanded", "false");
      expect(useStageRunLogQuery).toHaveBeenCalledWith("wf_1", "illustrate", "s1");
      expect(screen.getByTestId(RunLiveFeedTestId.Round)).toHaveTextContent("Round one text.");
    });

    it("a new round re-expands the latest", () => {
      const { rerender } = render(<RunLiveFeed items={[roundsItem(2)]} run={wfRun} />);
      fireEvent.click(screen.getAllByTestId(AccordionTestId.Summary)[0]!);
      rerender(<RunLiveFeed items={[roundsItem(3)]} run={wfRun} />);
      const summaries = screen.getAllByTestId(AccordionTestId.Summary);
      expect(summaries).toHaveLength(3);
      expect(summaries[2]).toHaveAttribute("aria-expanded", "true");
      expect(summaries[0]).toHaveAttribute("aria-expanded", "false");
    });

    it("keeps the latest round open when the live round becomes recorded", () => {
      const withLast = (stageRunId: string, live: boolean): FeedItem => {
        const base = roundsItem(2);
        if (base.kind !== "agent") throw new Error("agent expected");
        return {
          ...base,
          live,
          rounds: [
            { n: 1, stageRunId: "s1", live: false, state: "done" },
            { n: 2, stageRunId, live, state: live ? "working" : "done" },
          ],
        };
      };
      const { rerender } = render(
        <RunLiveFeed items={[withLast(LIVE_STAGE_RUN_ID, true)]} run={wfRun} />,
      );
      expect(screen.getAllByTestId(AccordionTestId.Summary)[1]).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      expect(useStageRunLogQuery).not.toHaveBeenCalled();
      rerender(<RunLiveFeed items={[withLast("s2", false)]} run={wfRun} />);
      const summaries = screen.getAllByTestId(AccordionTestId.Summary);
      expect(summaries[1]).toHaveAttribute("aria-expanded", "true");
      expect(summaries[0]).toHaveAttribute("aria-expanded", "false");
    });

    it("a single round renders without an accordion", () => {
      render(<RunLiveFeed items={[roundsItem(1)]} run={wfRun} />);
      expect(screen.queryAllByTestId(AccordionTestId.Root)).toHaveLength(0);
      expect(screen.getByText("Latest text.")).toBeInTheDocument();
    });
  });
});
