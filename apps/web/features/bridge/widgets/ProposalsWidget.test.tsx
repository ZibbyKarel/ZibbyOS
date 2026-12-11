import type { Proposal } from "@zibby/contracts";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, renderWithProviders, screen, within } from "../../../test/render";
import type { BridgeWidget } from "../grid/layout";
import {
  ProposalsWidget,
  ProposalsWidgetTestId,
  proposalExpiryDays,
  proposalPrompt,
} from "./ProposalsWidget";
import type { BridgeWidgetProps } from "./registry";

const d = vi.hoisted(() => ({
  proposals: [] as unknown[],
  pending: false,
  mutate: vi.fn(),
  isError: false,
  variables: undefined as unknown,
  reset: vi.fn(),
}));

vi.mock("../../proposals/queries", () => ({
  useProposalsQuery: () => ({
    data: d.proposals,
    isPending: d.pending,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("../../proposals/mutations", () => ({
  useDecideProposalMutation: () => ({
    mutate: d.mutate,
    reset: d.reset,
    isPending: false,
    isError: d.isError,
    variables: d.variables,
  }),
}));

const a = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../../automations/mutations", () => ({
  useCreateAutomationMutation: () => ({ mutate: a.create, isError: false }),
  useUpdateAutomationMutation: () => ({ mutate: au.update, isPending: false }),
}));
const g = vi.hoisted(() => ({ create: vi.fn(), goals: [] as unknown[] }));
const au = vi.hoisted(() => ({ update: vi.fn(), list: [] as unknown[] }));
vi.mock("../../goals/queries", () => ({ useGoalsQuery: () => ({ data: g.goals }) }));
vi.mock("../../automations/queries", () => ({ useAutomationsQuery: () => ({ data: au.list }) }));
vi.mock("../../goals/mutations", () => ({
  useCreateGoalMutation: () => ({ mutate: g.create, isError: false, isPending: false }),
}));
const sampleTask = {
  text: "/zibby:standup-post",
  target: { kind: "workflow", id: "wf", name: "Wf" },
};
const tq = vi.hoisted(() => ({
  data: undefined as unknown,
  isPending: false,
  isError: false,
}));
vi.mock("../../tasks/queries", () => ({
  useTaskQuery: () => ({ isPending: tq.isPending, isError: tq.isError, data: tq.data }),
}));
vi.mock("../../automations/components/AutomationFormDialog", () => ({
  AutomationFormDialog: (p: {
    initialText?: string;
    initialTarget?: { id?: string };
    onCreate: (body: unknown) => void;
  }) => (
    <button onClick={() => p.onCreate({ id: "auto" })} type="button">
      {`dialog:${p.initialText}:${p.initialTarget?.id}`}
    </button>
  ),
}));

const NOW = Date.parse("2026-10-24T12:00:00.000Z");
const DAY = 86_400_000;
const widget: BridgeWidget = { id: "w-p", type: "proposals", x: 0, y: 0, w: 4, h: 8 };
const setup = (over: Partial<BridgeWidgetProps> = {}): BridgeWidgetProps => ({
  widget,
  adding: false,
  onEmptyChange: vi.fn(),
  onCountChange: vi.fn(),
  selection: null,
  onOpen: vi.fn(),
  epicClosed: {},
  onEpicToggle: vi.fn(),
  ...over,
});
const proposal = (id: string, over: Partial<Proposal> = {}): Proposal => ({
  id,
  source: "pattern-extract",
  kind: "automation",
  text: `Text ${id}`,
  confidence: "medium",
  occurrences: 3,
  provenance: {},
  createdAt: new Date(NOW - DAY).toISOString(),
  lastSeenAt: new Date(NOW - DAY).toISOString(),
  expiresAt: new Date(NOW + 10 * DAY - 3600_000).toISOString(),
  status: "open",
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  d.proposals = [];
  d.pending = false;
  d.isError = false;
  d.variables = undefined;
  d.mutate.mockReset();
  a.create.mockReset();
  g.create.mockReset();
  g.goals = [];
  au.update.mockReset();
  au.list = [];
  d.reset.mockReset();
  tq.data = sampleTask;
  tq.isPending = false;
  tq.isError = false;
});
afterEach(() => vi.useRealTimers());

describe("proposalExpiryDays", () => {
  it("rounds up and floors at zero", () => {
    expect(proposalExpiryDays(new Date(NOW + 2.2 * DAY).toISOString(), NOW)).toBe(3);
    expect(proposalExpiryDays(new Date(NOW - DAY).toISOString(), NOW)).toBe(0);
  });
});

describe("ProposalsWidget", () => {
  it("renders edited text, source, confidence and expiry", () => {
    d.proposals = [proposal("a", { editedText: "Mine", confidence: "high", source: "gap-detect" })];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.getByText("Mine")).toBeTruthy();
    expect(screen.queryByText("Text a")).toBeNull();
    expect(screen.getByTestId(ProposalsWidgetTestId.Source).textContent).toBe(
      "Návrhy na automatizaci",
    );
    expect(screen.getByTestId(ProposalsWidgetTestId.Confidence).textContent).toBe("vysoká jistota");
    expect(screen.getByTestId(ProposalsWidgetTestId.Expiry).textContent).toBe("vyprší za 10 d");
    // Decision card: rationale from the occurrences, actions Approve / Reject in that order.
    expect(screen.getByText("Opakovalo se 3× ·")).toBeTruthy();
    const approve = screen.getByTestId(ProposalsWidgetTestId.Approve);
    const dismiss = screen.getByTestId(ProposalsWidgetTestId.Dismiss);
    expect(
      approve.compareDocumentPosition(dismiss) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    [{ noteId: "patterns-suggestions" }, "/knowledge/brain?note=vault%3Apatterns-suggestions"],
    [{ agentId: "bob", approvalId: "ap1" }, "/workforce/agents/bob"],
    [{ approvalId: "ap1" }, "/activity/approvals"],
    [{ noteId: "n", agentId: "bob" }, "/knowledge/brain?note=vault%3An"],
  ])("links provenance %j", (provenance, href) => {
    d.proposals = [proposal("a", { provenance })];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.getByTestId(ProposalsWidgetTestId.Provenance).getAttribute("href")).toBe(href);
  });

  it("an agent-factory row with an approval links to the approvals page, not the agent", () => {
    d.proposals = [
      proposal("a", { source: "agent-factory", provenance: { agentId: "bob", approvalId: "ap1" } }),
    ];
    const href = "/activity/approvals";
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.getByTestId(ProposalsWidgetTestId.Provenance).getAttribute("href")).toBe(href);
  });

  it("has no provenance link when there is none", () => {
    d.proposals = [proposal("a")];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.queryByTestId(ProposalsWidgetTestId.Provenance)).toBeNull();
  });

  it("dismisses a row", async () => {
    d.proposals = [proposal("a")];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    await userEvent.click(screen.getByTestId(ProposalsWidgetTestId.Dismiss));
    expect(d.mutate).toHaveBeenCalledWith({ params: { id: "a" }, body: { action: "dismiss" } });
  });

  it("agent-factory Dismiss is a hold-to-confirm: a single press does not dismiss", () => {
    d.proposals = [proposal("a", { source: "agent-factory" })];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    const button = screen.getByTestId(ProposalsWidgetTestId.Dismiss);
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    expect(d.mutate).not.toHaveBeenCalled();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    vi.spyOn(window, "requestAnimationFrame").mockImplementationOnce((cb) => {
      cb(2000);
      return 1;
    });
    fireEvent.pointerDown(button);
    expect(d.mutate).toHaveBeenCalledWith({ params: { id: "a" }, body: { action: "dismiss" } });
  });

  it("offers no Edit on an agent-factory row", () => {
    d.proposals = [proposal("a", { source: "agent-factory" })];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.queryByTestId(ProposalsWidgetTestId.Edit)).toBeNull();
    expect(screen.getByTestId(ProposalsWidgetTestId.Dismiss)).toBeTruthy();
  });

  it("edits: prefilled editor, guarded save, cancel restores", async () => {
    d.proposals = [proposal("a", { editedText: "Mine" })];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    await userEvent.click(screen.getByTestId(ProposalsWidgetTestId.Edit));
    const editor = within(screen.getByTestId(ProposalsWidgetTestId.Editor)).getByRole(
      "textbox",
    ) as HTMLTextAreaElement;
    expect(editor.value).toBe("Mine");
    const save = screen.getByTestId(ProposalsWidgetTestId.Save) as HTMLButtonElement;
    expect(save.disabled).toBe(true); // unchanged
    await userEvent.clear(editor);
    expect(save.disabled).toBe(true); // empty
    await userEvent.type(editor, "Better");
    expect(save.disabled).toBe(false);
    await userEvent.click(save);
    expect(d.mutate).toHaveBeenCalledWith(
      { params: { id: "a" }, body: { action: "edit", text: "Better" } },
      expect.anything(),
    );
    await userEvent.click(screen.getByTestId(ProposalsWidgetTestId.Cancel));
    expect(screen.queryByTestId(ProposalsWidgetTestId.Editor)).toBeNull();
    expect(screen.getByText("Mine")).toBeTruthy();
  });

  it("closes the editor only after a successful save", async () => {
    d.proposals = [proposal("a")];
    d.mutate.mockImplementation((_v: unknown, o?: { onSuccess?: () => void }) => o?.onSuccess?.());
    renderWithProviders(<ProposalsWidget {...setup()} />);
    await userEvent.click(screen.getByTestId(ProposalsWidgetTestId.Edit));
    await userEvent.type(
      within(screen.getByTestId(ProposalsWidgetTestId.Editor)).getByRole("textbox"),
      "!",
    );
    await userEvent.click(screen.getByTestId(ProposalsWidgetTestId.Save));
    expect(screen.queryByTestId(ProposalsWidgetTestId.Editor)).toBeNull();
  });

  it("shows a save error inline and keeps the typed text", async () => {
    d.proposals = [proposal("a")];
    d.isError = true;
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.getByTestId(ProposalsWidgetTestId.RowError)).toBeTruthy();
    await userEvent.click(screen.getByTestId(ProposalsWidgetTestId.Edit));
    const editor = within(screen.getByTestId(ProposalsWidgetTestId.Editor)).getByRole("textbox");
    await userEvent.type(editor, "!");
    await userEvent.click(screen.getByTestId(ProposalsWidgetTestId.Save));
    expect((editor as HTMLTextAreaElement).value).toBe("Text a!");
    expect(screen.getByTestId(ProposalsWidgetTestId.RowError)).toBeTruthy();
  });

  it("a failed dismiss shows the neutral action error; Cancel on an edit clears the row error", async () => {
    d.proposals = [proposal("a")];
    d.isError = true;
    d.variables = { params: { id: "a" }, body: { action: "dismiss" } };
    const { unmount } = renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.getByTestId(ProposalsWidgetTestId.RowError).textContent).toBe(
      "Akci se nepodařilo provést.",
    );
    unmount();
    d.variables = { params: { id: "a" }, body: { action: "edit", text: "x" } };
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.getByTestId(ProposalsWidgetTestId.RowError).textContent).toContain("uložit");
    await userEvent.click(screen.getByTestId(ProposalsWidgetTestId.Edit));
    await userEvent.click(screen.getByTestId(ProposalsWidgetTestId.Cancel));
    expect(d.reset).toHaveBeenCalled();
  });

  it("reports the count and shows the empty copy", () => {
    d.proposals = [proposal("a"), proposal("b")];
    const props = setup();
    const { unmount } = renderWithProviders(<ProposalsWidget {...props} />);
    expect(screen.getAllByTestId(ProposalsWidgetTestId.Row)).toHaveLength(2);
    expect(props.onCountChange).toHaveBeenLastCalledWith(expect.objectContaining({ count: 2 }));
    expect(props.onEmptyChange).toHaveBeenLastCalledWith(false);
    unmount();

    d.proposals = [];
    const empty = setup();
    renderWithProviders(<ProposalsWidget {...empty} />);
    expect(screen.getByTestId(ProposalsWidgetTestId.Empty).textContent).toBe(
      "Žádné návrhy ke kontrole.",
    );
    expect(empty.onEmptyChange).toHaveBeenLastCalledWith(true);
  });
});

describe("proposalPrompt", () => {
  it("prefers the stored sample", () => {
    expect(proposalPrompt({ provenance: { sample: "Standup" }, text: "x" })).toBe("Standup");
  });
  it("falls back to the first quoted group of the text, minus the activity prefix", () => {
    const text =
      'You created 13 similar tasks ("task created: Standup") in the past 30 days — automate it?';
    expect(proposalPrompt({ provenance: {}, text })).toBe("Standup");
  });
  it("is undefined when there is nothing to prefill from", () => {
    expect(proposalPrompt({ provenance: {}, text: "no quote" })).toBeUndefined();
  });
});

describe("ProposalsWidget approve", () => {
  it("prefills from the sample when the proposal has no task", () => {
    tq.data = undefined;
    d.proposals = [proposal("g", { source: "gap-detect", provenance: { sample: "Standup" } })];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    fireEvent.click(screen.getByTestId(ProposalsWidgetTestId.Approve));
    expect(screen.getByText("dialog:Standup:undefined")).toBeTruthy();
  });

  it("prefills from the sample when the task is gone", () => {
    tq.data = undefined;
    tq.isError = true;
    d.proposals = [
      proposal("g", {
        source: "gap-detect",
        provenance: { taskId: "gone", sample: "Standup" },
      }),
    ];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    fireEvent.click(screen.getByTestId(ProposalsWidgetTestId.Approve));
    expect(screen.getByText("dialog:Standup:undefined")).toBeTruthy();
  });

  it("a gap-detect row approves via a prefilled automation dialog, then marks it approved", () => {
    d.proposals = [proposal("g", { source: "gap-detect", provenance: { taskId: "t1" } })];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.queryByTestId(ProposalsWidgetTestId.Edit)).toBeNull();
    fireEvent.click(screen.getByTestId(ProposalsWidgetTestId.Approve));
    fireEvent.click(screen.getByText("dialog:/zibby:standup-post:wf"));
    expect(a.create).toHaveBeenCalledWith({ body: { id: "auto" } }, expect.any(Object));
    const opts = a.create.mock.calls[0]?.[1] as { onSuccess: () => void };
    opts.onSuccess();
    expect(d.mutate).toHaveBeenCalledWith({ params: { id: "g" }, body: { action: "approve" } });
  });

  it("a goal proposal shows the Goal badge and accepting creates a PAUSED goal, then approves", () => {
    d.proposals = [
      proposal("gl", {
        source: "gap-detect",
        kind: "goal",
        goal: { presetId: "ci-stays-green", name: "CI zůstává zelené", outcome: "CI je zelené." },
      }),
    ];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.getByTestId(ProposalsWidgetTestId.Kind).textContent).toContain("Cíl");
    fireEvent.click(screen.getByTestId(ProposalsWidgetTestId.Approve));
    const [call, opts] = g.create.mock.calls[0] as [
      { body: { id: string; enabled: boolean; cadence: unknown } },
      { onSuccess: () => void },
    ];
    expect(call.body).toMatchObject({ id: "ci-stays-green", enabled: false });
    expect(call.body.cadence).toBeTruthy();
    expect(a.create).not.toHaveBeenCalled();
    opts.onSuccess();
    expect(d.mutate).toHaveBeenCalledWith({ params: { id: "gl" }, body: { action: "approve" } });
  });

  it("derives a free goal id when the preset's id is already taken", () => {
    g.goals = [{ id: "ci-stays-green" }];
    d.proposals = [
      proposal("gl", {
        source: "gap-detect",
        kind: "goal",
        goal: { presetId: "ci-stays-green", name: "CI", outcome: "CI je zelené." },
      }),
    ];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    fireEvent.click(screen.getByTestId(ProposalsWidgetTestId.Approve));
    const [call] = g.create.mock.calls[0] as [{ body: { id: string; enabled: boolean } }];
    expect(call.body).toMatchObject({ id: "ci-stays-green-2", enabled: false });
  });
});

describe("ProposalsWidget goal retry", () => {
  it("retrying after a failed approve does not create a second goal", () => {
    g.create.mockClear();
    d.mutate.mockClear();
    d.proposals = [
      proposal("gl", {
        source: "gap-detect",
        kind: "goal",
        goal: { presetId: "ci-stays-green", name: "CI", outcome: "CI je zelené." },
      }),
    ];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    fireEvent.click(screen.getByTestId(ProposalsWidgetTestId.Approve));
    const [, opts] = g.create.mock.calls[0] as [unknown, { onSuccess: () => void }];
    act(() => opts.onSuccess());
    d.mutate.mockClear();
    fireEvent.click(screen.getByTestId(ProposalsWidgetTestId.Approve));
    expect(g.create).toHaveBeenCalledTimes(1);
    expect(d.mutate).toHaveBeenCalledWith({ params: { id: "gl" }, body: { action: "approve" } });
  });
});

describe("ProposalsWidget empty state", () => {
  it("lists disabled producers and Zapnout enables via the update mutation", () => {
    au.list = [
      { id: "gap-detect", name: "Návrhy na automatizaci", enabled: false },
      { id: "nightly-patterns", name: "Extrakce vzorů", enabled: true },
      { id: "other", name: "Other", enabled: false },
    ];
    const props = setup();
    renderWithProviders(<ProposalsWidget {...props} />);
    // The frame must not collapse, or the hint is unreachable.
    expect(props.onEmptyChange).toHaveBeenLastCalledWith(false);
    const hint = screen.getByTestId(ProposalsWidgetTestId.DisabledHint);
    expect(hint.textContent).toContain("Návrhy jsou vypnuté: Návrhy na automatizaci");
    expect(hint.textContent).not.toContain("Extrakce");
    fireEvent.click(screen.getByTestId(ProposalsWidgetTestId.Enable));
    expect(au.update).toHaveBeenCalledWith({
      params: { id: "gap-detect" },
      body: { enabled: true },
    });
  });

  it("shows no hint when every producer is enabled", () => {
    au.list = [{ id: "gap-detect", name: "X", enabled: true }];
    renderWithProviders(<ProposalsWidget {...setup()} />);
    expect(screen.queryByTestId(ProposalsWidgetTestId.DisabledHint)).toBeNull();
  });
});
