import type { QuickAction } from "@zibby/contracts";
import { ActionPillTestId, DropdownTestId } from "@zibby/design-system";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, renderWithProviders, screen, within } from "../../../test/render";
import type { BridgeWidget } from "../grid/layout";
import type { BridgeWidgetProps } from "./registry";
import { QuickActionFormTestId } from "./QuickActionForm";
import { QuickActionsWidget, QuickActionsWidgetTestId } from "./QuickActionsWidget";

const d = vi.hoisted(() => ({
  actions: [] as unknown[],
  pending: false,
  createPending: false,
  setPending: false,
  agents: undefined as unknown[] | undefined,
  workflows: undefined as unknown[] | undefined,
  create: vi.fn(),
  openNewTask: vi.fn(),
  set: vi.fn(),
}));

vi.mock("../../tasks/TaskContext", () => ({ useNewTask: () => ({ open: d.openNewTask }) }));
vi.mock("../../automations/queries", () => ({ useAutomationsQuery: () => ({ data: [] }) }));
vi.mock("../../quick-actions/queries", () => ({
  getQuickActionsQueryKey: () => ["quick-actions"],
  useQuickActionsQuery: () => ({ data: d.actions, isPending: d.pending }),
}));
vi.mock("../../quick-actions/mutations", () => ({
  useSetQuickActionsMutation: () => ({ mutate: d.set, isPending: d.setPending }),
}));
vi.mock("../../tasks/mutations", () => ({
  useCreateTaskMutation: () => ({ mutate: d.create, isPending: d.createPending }),
}));
// The real CommandLine pulls a dozen catalogs; a plain textarea with its contract
// (onTextChange mirror, Enter → onSubmit) is enough here.
vi.mock("../../tasks/components/CommandLine/CommandLine", () => ({
  CommandLine: (p: {
    onTextChange?: (t: string) => void;
    onSubmit: (t: string) => void;
    allowSkillMentions?: boolean;
  }) => (
    <textarea
      data-allow-skills={String(p.allowSkillMentions)}
      data-testid="cl-input"
      onChange={(e) => p.onTextChange?.(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") p.onSubmit(e.currentTarget.value);
      }}
    />
  ),
}));
vi.mock("../../agents/queries", () => ({
  useAgentsQuery: () => ({ data: d.agents }),
}));
vi.mock("../../workflows/queries", () => ({
  useWorkflowsQuery: () => ({ data: d.workflows }),
}));

const widget: BridgeWidget = { id: "w-qa", type: "quickActions", x: 0, y: 0, w: 4, h: 8 };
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

const KODER = { kind: "agent", id: "coder", name: "Kodér" } as const;
const deploy: QuickAction = { id: "a1", label: "Deploy", text: "Run deploy", target: KODER };
const lint: QuickAction = { id: "a2", label: "Lint", text: "Run lint" };

beforeEach(() => {
  d.actions = [deploy, lint];
  d.pending = false;
  d.createPending = false;
  d.setPending = false;
  d.agents = [{ id: "coder", name: "Kodér" }];
  d.workflows = [{ id: "ship", name: "Ship it" }];
  d.create.mockReset();
  d.set.mockReset();
});

describe("QuickActionsWidget", () => {
  it("lists actions with target name or Auto", () => {
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    const rows = screen.getAllByTestId(ActionPillTestId.Root);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Deploy");
    expect(rows[0]).toHaveTextContent("Kodér");
    expect(rows[1]).toHaveTextContent("Lint");
    expect(rows[1]).toHaveTextContent("Automaticky");
  });

  it("Run enqueues the task with the stored target", async () => {
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    await userEvent.click(screen.getAllByTestId(QuickActionsWidgetTestId.Run)[0] as HTMLElement);
    expect(d.create.mock.calls[0]?.[0]).toEqual({
      body: { title: "Deploy", text: "Run deploy", target: KODER },
    });
  });

  it("Run without target sends no target key", async () => {
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    await userEvent.click(screen.getAllByTestId(QuickActionsWidgetTestId.Run)[1] as HTMLElement);
    const body = d.create.mock.calls[0]?.[0].body as object;
    expect("target" in body).toBe(false);
  });

  it("Run is disabled while pending", () => {
    d.createPending = true;
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    for (const b of screen.getAllByTestId(QuickActionsWidgetTestId.Run)) expect(b).toBeDisabled();
  });

  it("shows Queued after a successful run", async () => {
    d.create.mockImplementation((_v, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    await userEvent.click(screen.getAllByTestId(QuickActionsWidgetTestId.Run)[0] as HTMLElement);
    expect(screen.getAllByTestId(ActionPillTestId.Root)[0]).toHaveTextContent("Zařazeno do fronty");
  });

  it("not adding: no add form and no remove", () => {
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    expect(screen.queryByTestId(QuickActionFormTestId.Submit)).toBeNull();
    expect(screen.queryByTestId(QuickActionsWidgetTestId.Remove)).toBeNull();
  });

  it("adding: Remove drops only that action", async () => {
    d.actions = [deploy, lint, { id: "a3", label: "Test", text: "t" }];
    renderWithProviders(<QuickActionsWidget {...setup({ adding: true })} />);
    await userEvent.click(screen.getAllByTestId(QuickActionsWidgetTestId.Remove)[1] as HTMLElement);
    expect(d.set.mock.calls[0]?.[0]).toEqual({
      body: [deploy, { id: "a3", label: "Test", text: "t" }],
    });
  });

  it("Run sends immediate: true for an immediate action", async () => {
    d.actions = [{ ...deploy, immediate: true }, lint];
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    await userEvent.click(screen.getAllByTestId(QuickActionsWidgetTestId.Run)[0] as HTMLElement);
    expect(d.create.mock.calls[0]?.[0].body).toMatchObject({ immediate: true });
  });

  it("adding: checking Run immediately stores immediate: true on the added action", async () => {
    renderWithProviders(<QuickActionsWidget {...setup({ adding: true })} />);
    await userEvent.type(screen.getByTestId(QuickActionFormTestId.Label), "Now");
    await userEvent.type(screen.getByTestId("cl-input"), "do it");
    const box = screen.getByTestId(QuickActionFormTestId.Immediate);
    expect(box).toHaveAccessibleName("Spustit okamžitě");
    await userEvent.click(box);
    await userEvent.click(screen.getByTestId(QuickActionFormTestId.Submit));
    expect((d.set.mock.calls[0]?.[0].body as QuickAction[])[2]).toMatchObject({ immediate: true });
  });

  it("adding: Add appends a trimmed action with the chosen target", async () => {
    renderWithProviders(<QuickActionsWidget {...setup({ adding: true })} />);
    await userEvent.type(screen.getByTestId(QuickActionFormTestId.Label), " Deploy ");
    await userEvent.type(screen.getByTestId("cl-input"), " Run deploy ");
    const target = screen.getByTestId(QuickActionFormTestId.Target);
    await userEvent.click(within(target).getByTestId(DropdownTestId.Trigger));
    const option = screen
      .getAllByTestId(DropdownTestId.Option)
      .find((o) => o.textContent?.includes("Kodér"));
    await userEvent.click(option as HTMLElement);
    await userEvent.click(screen.getByTestId(QuickActionFormTestId.Submit));

    const body = d.set.mock.calls[0]?.[0].body as QuickAction[];
    expect(body).toHaveLength(3);
    expect(body[2]).toMatchObject({ label: "Deploy", text: "Run deploy", target: KODER });
    expect("immediate" in (body[2] as object)).toBe(false);
    expect(body[2]?.id).toMatch(/^qa-/);
  });

  it("adding: blank label or text disables Add and a real submit is ignored", async () => {
    renderWithProviders(<QuickActionsWidget {...setup({ adding: true })} />);
    await userEvent.type(screen.getByTestId(QuickActionFormTestId.Label), "  ");
    await userEvent.type(screen.getByTestId("cl-input"), "something");
    expect(screen.getByTestId(QuickActionFormTestId.Submit)).toBeDisabled();
    fireEvent.submit(screen.getByTestId(QuickActionFormTestId.Form));
    expect(d.set).not.toHaveBeenCalled();
  });

  it("adding: the label forwards its length limit; the text field offers / skills", () => {
    renderWithProviders(<QuickActionsWidget {...setup({ adding: true })} />);
    expect(screen.getByTestId(QuickActionFormTestId.Label)).toHaveAttribute("maxlength", "80");
    expect(screen.getByTestId(QuickActionFormTestId.Text)).toContainElement(
      screen.getByTestId("cl-input"),
    );
    expect(screen.getByTestId("cl-input")).toHaveAttribute("data-allow-skills", "true");
  });

  it("adding: Enter in the text field adds the action like the Add button", async () => {
    renderWithProviders(<QuickActionsWidget {...setup({ adding: true })} />);
    await userEvent.type(screen.getByTestId(QuickActionFormTestId.Label), "Standup");
    await userEvent.type(screen.getByTestId("cl-input"), "/zibby:standup-post{Enter}");
    const body = d.set.mock.calls[0]?.[0].body as QuickAction[];
    expect(body[2]).toMatchObject({ label: "Standup", text: "/zibby:standup-post" });
  });

  it("adding: Add is disabled at 50 actions", async () => {
    d.actions = Array.from({ length: 50 }, (_, i) => ({ id: `a${i}`, label: `L${i}`, text: "t" }));
    renderWithProviders(<QuickActionsWidget {...setup({ adding: true })} />);
    await userEvent.type(screen.getByTestId(QuickActionFormTestId.Label), "x");
    await userEvent.type(screen.getByTestId("cl-input"), "y");
    expect(screen.getByTestId(QuickActionFormTestId.Submit)).toBeDisabled();
  });

  it("adding: Remove and Add are disabled while the list mutation is pending", async () => {
    d.setPending = true;
    renderWithProviders(<QuickActionsWidget {...setup({ adding: true })} />);
    for (const b of screen.getAllByTestId(QuickActionsWidgetTestId.Remove))
      expect(b).toBeDisabled();
    await userEvent.type(screen.getByTestId(QuickActionFormTestId.Label), "x");
    await userEvent.type(screen.getByTestId("cl-input"), "y");
    expect(screen.getByTestId(QuickActionFormTestId.Submit)).toBeDisabled();
  });

  it("adding: Remove builds the next list from the latest cache, not the rendered prop", async () => {
    const qc = new QueryClient();
    // A newer saved list than the (stale) rendered one: it already lacks "a2".
    qc.setQueryData(["quick-actions"], { status: 200, body: [deploy] });
    renderWithProviders(
      <QueryClientProvider client={qc}>
        <QuickActionsWidget {...setup({ adding: true })} />
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getAllByTestId(QuickActionsWidgetTestId.Remove)[0] as HTMLElement);
    expect(d.set.mock.calls[0]?.[0]).toEqual({ body: [] });
  });

  it("a missing target disables Run and says so", () => {
    d.agents = [];
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    expect(screen.getAllByTestId(QuickActionsWidgetTestId.Run)[0]).toBeDisabled();
    expect(screen.getAllByTestId(ActionPillTestId.Root)[0]).toHaveTextContent("Cíl už neexistuje");
    expect(screen.getAllByTestId(QuickActionsWidgetTestId.Run)[1]).toBeEnabled();
  });

  it("while catalogs load, the stored target name shows and Run stays enabled", () => {
    d.agents = undefined;
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    expect(screen.getAllByTestId(QuickActionsWidgetTestId.Run)[0]).toBeEnabled();
    expect(screen.getAllByTestId(ActionPillTestId.Root)[0]).toHaveTextContent("Kodér");
  });

  it("a renamed target shows and sends the live name", async () => {
    d.agents = [{ id: "coder", name: "Kodér 2" }];
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    expect(screen.getAllByTestId(ActionPillTestId.Root)[0]).toHaveTextContent("Kodér 2");
    await userEvent.click(screen.getAllByTestId(QuickActionsWidgetTestId.Run)[0] as HTMLElement);
    expect(d.create.mock.calls[0]?.[0]).toEqual({
      body: {
        title: "Deploy",
        text: "Run deploy",
        target: { kind: "agent", id: "coder", name: "Kodér 2" },
      },
    });
  });

  it("Queued clears after 5 seconds", () => {
    vi.useFakeTimers();
    try {
      d.create.mockImplementation((_v, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
      renderWithProviders(<QuickActionsWidget {...setup()} />);
      fireEvent.click(screen.getAllByTestId(QuickActionsWidgetTestId.Run)[0] as HTMLElement);
      const row = screen.getAllByTestId(ActionPillTestId.Root)[0];
      expect(row).toHaveTextContent("Zařazeno do fronty");
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      expect(row).toHaveTextContent("Kodér");
    } finally {
      vi.useRealTimers();
    }
  });

  it("never collapses (the dashed Add pill stays) and the pill toggles the add form", async () => {
    d.actions = [];
    const empty = setup();
    renderWithProviders(<QuickActionsWidget {...empty} />);
    expect(empty.onEmptyChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId(QuickActionFormTestId.Form)).toBeNull();
    await userEvent.click(screen.getByTestId(QuickActionsWidgetTestId.Add));
    expect(screen.getByTestId(QuickActionFormTestId.Form)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId(QuickActionFormTestId.Cancel));
    expect(screen.queryByTestId(QuickActionFormTestId.Form)).toBeNull();
  });

  it("the label opens the new-task sheet prefilled while the play glyph only runs", async () => {
    renderWithProviders(<QuickActionsWidget {...setup()} />);
    await userEvent.click(screen.getAllByTestId(ActionPillTestId.Open)[0] as HTMLElement);
    expect(d.openNewTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Deploy",
        text: "Run deploy",
        target: expect.objectContaining({ kind: "agent", id: "coder" }),
      }),
    );
    expect(d.create).not.toHaveBeenCalled();
  });
});
