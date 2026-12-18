import type { ChatMessage } from "@zibby/contracts";
import { ZibbySessionPanelTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen, within } from "../../../test/render";
import type { SessionArtifact } from "../sessionArtifacts";
import { ZibbySession, ZibbySessionTestId, formatTokens, latestContextUsage } from "./ZibbySession";

const runsState = vi.hoisted(() => ({ runs: [] as unknown[] }));
vi.mock("../../workflows", () => ({
  useWorkflowRunsByIdQuery: (ids: string[]) =>
    ids.map((_, i) => ({ data: runsState.runs[i], isPending: false, isError: false })),
  useWorkflowRunQuery: () => ({ data: undefined, isPending: true, isError: false }),
  useWorkflowsQuery: () => ({
    data: [
      {
        id: "delivery",
        phases: ["architect", "plan", "coder", "review", "docs"].map((id) => ({ id })),
      },
    ],
  }),
}));

const limitsState = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock("../../limits/queries", () => ({ useLimitsQuery: () => ({ data: limitsState.data }) }));

const run = (over: Record<string, unknown>) => ({
  runId: "delivery_1",
  kind: "workflow",
  owner: "delivery",
  status: "running",
  pct: null,
  title: "Delivery",
  prompt: "",
  project: "p",
  startedAt: "2026-12-07T10:00:00.000Z",
  logBase: null,
  ...over,
});

const stage = (phaseId: string, status: string, extra: Record<string, unknown> = {}) => ({
  phaseId,
  runId: `${phaseId}-r`,
  attempt: 1,
  status,
  ...extra,
});

const runArtifact: SessionArtifact = {
  key: "run:delivery_1",
  kind: "run",
  title: "delivery_1",
  id: "delivery_1",
};

function renderSession(props: Partial<Parameters<typeof ZibbySession>[0]> = {}) {
  const onOpenRun = vi.fn();
  renderWithProviders(
    <ZibbySession
      artifacts={[runArtifact]}
      liveToolEvents={[]}
      messages={[]}
      onHide={vi.fn()}
      onOpenArtifact={vi.fn()}
      onOpenRun={onOpenRun}
      usage={null}
      {...props}
    />,
  );
  return { onOpenRun };
}

beforeEach(() => {
  runsState.runs = [];
  limitsState.data = undefined;
});

describe("ZibbySession — limits", () => {
  it("shows both windows and the stale mark", () => {
    limitsState.data = {
      rolling: { usedPct: 42, resetsAt: null },
      weekly: { usedPct: 77, resetsAt: null },
      capturedAt: null,
      stale: true,
    };
    renderSession({ artifacts: [] });
    const block = screen.getByTestId(ZibbySessionTestId.Limits);
    expect(block).toHaveTextContent("42%");
    expect(block).toHaveTextContent("77%");
    expect(block).toHaveTextContent("neaktuální");
  });

  it("labels the limits block and shows the reset caption for a future resetsAt", () => {
    limitsState.data = {
      rolling: { usedPct: 10, resetsAt: new Date(Date.now() + 2 * 3600_000).toISOString() },
      weekly: { usedPct: 20, resetsAt: null },
      capturedAt: null,
      stale: false,
    };
    renderSession({ artifacts: [] });
    const block = screen.getByTestId(ZibbySessionTestId.Limits);
    expect(block).toHaveAttribute("aria-label", "Limity využití");
    expect(block).toHaveTextContent(/reset za \S/);
  });

  it("flags the limits block while the last turn ended with a limit error", () => {
    limitsState.data = {
      rolling: { usedPct: 100, resetsAt: null },
      weekly: { usedPct: 20, resetsAt: null },
      capturedAt: null,
      stale: false,
    };
    const at = "2026-12-18T10:00:00.000Z";
    const limitLine: ChatMessage = {
      id: "err-1",
      role: "assistant",
      text: "usage limit",
      at,
      errorKind: "limit",
    };
    const { unmount } = renderWithProviders(
      <ZibbySession
        artifacts={[]}
        liveToolEvents={[]}
        messages={[{ id: "u1", role: "user", text: "ahoj", at }, limitLine]}
        onHide={vi.fn()}
        onOpenArtifact={vi.fn()}
        onOpenRun={vi.fn()}
        usage={null}
      />,
    );
    expect(screen.getByTestId(ZibbySessionTestId.LimitHit)).toHaveTextContent("Limit vyčerpán");
    unmount();
    // The next turn started: the flag clears.
    renderSession({
      artifacts: [],
      messages: [limitLine, { id: "u2", role: "user", text: "x", at }],
    });
    expect(screen.queryByTestId(ZibbySessionTestId.LimitHit)).toBeNull();
  });

  it("hides the limit chip once the limit's reset time has passed", () => {
    limitsState.data = {
      rolling: { usedPct: 100, resetsAt: null },
      weekly: { usedPct: 20, resetsAt: null },
      capturedAt: null,
      stale: false,
    };
    const at = "2026-12-18T10:00:00.000Z";
    const line = (resetsAt: string): ChatMessage => ({
      id: "err-1",
      role: "assistant",
      text: "usage limit",
      at,
      errorKind: "limit",
      resetsAt,
    });
    const { unmount } = renderWithProviders(
      <ZibbySession
        artifacts={[]}
        liveToolEvents={[]}
        messages={[line(new Date(Date.now() - 60_000).toISOString())]}
        onHide={vi.fn()}
        onOpenArtifact={vi.fn()}
        onOpenRun={vi.fn()}
        usage={null}
      />,
    );
    expect(screen.queryByTestId(ZibbySessionTestId.LimitHit)).toBeNull();
    unmount();
    renderSession({
      artifacts: [],
      messages: [line(new Date(Date.now() + 3600_000).toISOString())],
    });
    expect(screen.getByTestId(ZibbySessionTestId.LimitHit)).toBeInTheDocument();
  });

  it("shows the limit chip without a reset time only while the 5h window is full", () => {
    limitsState.data = {
      rolling: { usedPct: 40, resetsAt: null },
      weekly: { usedPct: 20, resetsAt: null },
      capturedAt: null,
      stale: false,
    };
    renderSession({
      artifacts: [],
      messages: [
        {
          id: "e",
          role: "assistant",
          text: "x",
          at: "2026-12-18T10:00:00.000Z",
          errorKind: "limit",
        },
      ],
    });
    expect(screen.queryByTestId(ZibbySessionTestId.LimitHit)).toBeNull();
  });

  it("renders no limits block without data", () => {
    renderSession({ artifacts: [] });
    expect(screen.queryByTestId(ZibbySessionTestId.Limits)).toBeNull();
  });
});

describe("ZibbySession — subagents", () => {
  it("groups a workflow run: finished stages fold into one row, live stages get their own", () => {
    runsState.runs = [
      run({
        stageRuns: [
          stage("architect", "done"),
          stage("plan", "done"),
          stage("coder", "running", { engineModel: "sonnet" }),
          // A loop re-ran coder: the latest attempt wins.
          stage("coder", "running", { attempt: 2, engineModel: "sonnet" }),
        ],
      }),
    ];
    const { onOpenRun } = renderSession();
    const section = screen.getByTestId(`${ZibbySessionPanelTestId.Section}-agents`);
    expect(screen.getByTestId(`${ZibbySessionPanelTestId.SectionToggle}-agents`)).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    // The phase total comes from the workflow definition, not the dispatched stages.
    expect(within(section).getByTestId(ZibbySessionPanelTestId.GroupHeader)).toHaveTextContent(
      "Deliveryfáze 3/5",
    );
    const rows = within(section).getAllByTestId(ZibbySessionPanelTestId.Row);
    expect(rows).toHaveLength(3);
    expect(rows[2]).toHaveTextContent("review, docs");
    expect(rows[2]).toHaveTextContent("ve frontě");
    expect(rows[0]).toHaveTextContent("✓ architect, plan");
    expect(rows[1]).toHaveTextContent("coder");
    expect(rows[1]).toHaveTextContent("sonnet");
    fireEvent.click(rows[1]!);
    expect(onOpenRun).toHaveBeenCalledWith("delivery_1");
  });

  it("collapses to the one-line summary when everything finished", () => {
    runsState.runs = [run({ status: "done", stageRuns: [stage("a", "done")] })];
    renderSession();
    expect(screen.getByTestId(`${ZibbySessionPanelTestId.SectionToggle}-agents`)).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("hides the section without subagents and shows no context footer without usage", () => {
    renderSession({ artifacts: [] });
    expect(screen.queryByTestId(`${ZibbySessionPanelTestId.Section}-agents`)).toBeNull();
    expect(screen.queryByTestId(ZibbySessionPanelTestId.Context)).toBeNull();
  });
});

describe("ZibbySession — Claude subagent calls", () => {
  const live = [
    { name: "Agent", callId: "a1", status: "started" as const, summary: "research" },
    { name: "Agent", status: "ok" as const },
  ];

  it("a call row with a call id selects that subagent and marks the open one", () => {
    const onSelectSubagent = vi.fn();
    renderSession({ artifacts: [], liveToolEvents: live, onSelectSubagent, activeSubagent: "a1" });
    const rows = screen.getAllByTestId(ZibbySessionPanelTestId.Row);
    expect(rows).toHaveLength(2);
    const row = screen.getByRole("button", { name: "Otevřít subagenta research" });
    expect(row).toHaveAttribute("aria-current", "true");
    fireEvent.click(row);
    expect(onSelectSubagent).toHaveBeenCalledWith("a1");
    // A call without a call id (old transcript) has no log to open: a static row.
    expect(rows[1]!.tagName).not.toBe("BUTTON");
  });
});

describe("context helpers", () => {
  const m = (over: Partial<ChatMessage>): ChatMessage =>
    ({ id: "x", role: "assistant", text: "", at: "", ...over }) as ChatMessage;

  it("takes the newest usage, stale after a compact / clear divider", () => {
    const u1 = { contextTokens: 1000, contextWindow: 200000 };
    const u2 = { contextTokens: 2000, contextWindow: 200000 };
    expect(latestContextUsage([m({ usage: u1 }), m({ usage: u2 }), m({ role: "user" })])).toBe(u2);
    expect(latestContextUsage([m({ usage: u1 }), m({ divider: { kind: "compact" } })])).toBeNull();
    expect(latestContextUsage([m({ usage: u1 }), m({ divider: { kind: "engine-switch" } })])).toBe(
      u1,
    );
  });

  it("formats tokens", () => {
    expect(formatTokens(128_400)).toBe("128k");
    expect(formatTokens(512)).toBe("512");
  });
});
