import { FeedRowTestId, StickyLabelTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import type { BriefingNeedsYouItem } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "../../../test/render";
import type { BridgeWidget } from "../grid/layout";
import type { BridgeWidgetProps } from "./registry";
import { NeedsYouWidget, NeedsYouWidgetTestId } from "./NeedsYouWidget";

const d = vi.hoisted(() => ({ needsYou: [] as unknown[], push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: d.push }) }));
vi.mock("../../briefing/queries", () => ({
  useBriefingQuery: () => ({ data: { needsYou: d.needsYou }, isPending: false, isError: false }),
}));

const item = (
  kind: BriefingNeedsYouItem["kind"],
  refs: BriefingNeedsYouItem["refs"] = {},
  over: Partial<BriefingNeedsYouItem> = {},
): BriefingNeedsYouItem => ({
  kind,
  id: `${kind}-1`,
  summary: `${kind} summary`,
  at: "2027-01-01T08:00:00.000Z",
  refs,
  ...over,
});

const widget: BridgeWidget = { id: "w-need", type: "needsYou", x: 0, y: 0, w: 12, h: 5 };
const setup = (): BridgeWidgetProps => ({
  widget,
  adding: false,
  onEmptyChange: vi.fn(),
  onCountChange: vi.fn(),
  selection: null,
  onOpen: vi.fn(),
  epicClosed: {},
  onEpicToggle: vi.fn(),
});

const click = async (text: string) => userEvent.setup().click(screen.getByText(text));

beforeEach(() => {
  d.needsYou = [];
  d.push.mockClear();
});

describe("NeedsYouWidget", () => {
  it("groups items in NEEDS_YOU_GROUP_ORDER under Czech labels", () => {
    d.needsYou = [item("pr-merge"), item("approval"), item("question")];
    renderWithProviders(<NeedsYouWidget {...setup()} />);
    expect(screen.getAllByTestId(StickyLabelTestId.Root).map((e) => e.textContent)).toEqual([
      "Otázky agentů",
      "Schválení",
      "PR čekající na merge",
    ]);
    expect(screen.getAllByTestId(NeedsYouWidgetTestId.Row)).toHaveLength(3);
  });

  it("reports every item as 'you'", () => {
    d.needsYou = [item("pr-merge"), item("approval"), item("question")];
    const props = setup();
    renderWithProviders(<NeedsYouWidget {...props} />);
    expect(props.onCountChange).toHaveBeenCalledWith(expect.objectContaining({ count: 3, you: 3 }));
  });

  it.each(["approval", "question"] as const)("a %s row opens the approval sheet", async (kind) => {
    d.needsYou = [item(kind, { approvalId: "ap1" })];
    const props = setup();
    renderWithProviders(<NeedsYouWidget {...props} />);
    await click(`${kind} summary`);
    expect(props.onOpen).toHaveBeenCalledWith({
      kind: "approval",
      id: "ap1",
      widgetId: "w-need",
      key: `w-need:${kind}:${kind}-1`,
    });
  });

  it("a goal row opens the goal sheet", async () => {
    d.needsYou = [item("goal", { goalId: "g1" })];
    const props = setup();
    renderWithProviders(<NeedsYouWidget {...props} />);
    await click("goal summary");
    expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: "goal", id: "g1" }));
  });

  it("a parked run row opens the run", async () => {
    d.needsYou = [item("parked", { runRef: "r9" })];
    const props = setup();
    renderWithProviders(<NeedsYouWidget {...props} />);
    await click("parked summary");
    expect(props.onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "run", id: "r9", href: "/activity/runs/r9" }),
    );
  });

  it("a dead-letter row navigates to its task", async () => {
    d.needsYou = [item("parked", { taskId: "t3" })];
    renderWithProviders(<NeedsYouWidget {...setup()} />);
    await click("parked summary");
    expect(d.push).toHaveBeenCalledWith("/work/tasks/t3");
  });

  it("a pr-merge row links to its ticket", async () => {
    d.needsYou = [item("pr-merge", { projectId: "acme", itemId: "r1" })];
    renderWithProviders(<NeedsYouWidget {...setup()} />);
    await click("pr-merge summary");
    expect(d.push).toHaveBeenCalledWith("/dashboard/inbox/issues/acme/r1");
  });

  it("renders summaries as plain text", () => {
    d.needsYou = [item("question", {}, { summary: "<b>x</b>" })];
    renderWithProviders(<NeedsYouWidget {...setup()} />);
    expect(screen.getByTestId(FeedRowTestId.Text).textContent).toBe("<b>x</b>");
  });

  it("empty needsYou reports empty", () => {
    const props = setup();
    renderWithProviders(<NeedsYouWidget {...props} />);
    expect(screen.getByTestId(NeedsYouWidgetTestId.Empty)).toBeInTheDocument();
    expect(props.onEmptyChange).toHaveBeenCalledWith(true);
  });
});
