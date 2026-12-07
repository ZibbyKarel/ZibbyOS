import userEvent from "@testing-library/user-event";
import { DropdownTestId, ToggleTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, within } from "../../../test/render";
import type { BridgeWidget } from "../grid/layout";
import {
  AutomationsWidget,
  AutomationsWidgetSettings,
  AutomationsWidgetTestId,
} from "./AutomationsWidget";
import type { BridgeWidgetProps } from "./registry";

const d = vi.hoisted(() => ({
  automations: [] as unknown[],
  mutate: vi.fn(),
  pending: false,
  pendingId: "",
}));
vi.mock("../../automations/queries", () => ({
  useAutomationsQuery: () => ({ data: d.automations, isPending: false, isError: false }),
}));
vi.mock("../../automations/mutations", () => ({
  useUpdateAutomationMutation: () => ({
    mutate: d.mutate,
    isPending: d.pending,
    variables: { params: { id: d.pendingId } },
  }),
}));

const widget = (scope?: BridgeWidget["scope"]): BridgeWidget => ({
  id: "w-auto",
  type: "automations",
  x: 0,
  y: 0,
  w: 4,
  h: 6,
  scope,
});
const setup = (over: Partial<BridgeWidgetProps> = {}): BridgeWidgetProps => ({
  widget: widget(),
  adding: false,
  onEmptyChange: vi.fn(),
  onCountChange: vi.fn(),
  selection: null,
  onOpen: vi.fn(),
  epicClosed: {},
  onEpicToggle: vi.fn(),
  ...over,
});
const auto = (id: string, enabled: boolean, name?: string) => ({ id, name, enabled });

beforeEach(() => {
  d.mutate.mockClear();
  d.pending = false;
  d.automations = [auto("alpha", true, "Alpha"), auto("beta", false, "Beta"), auto("gamma", true)];
});

const rows = () => screen.getAllByTestId(AutomationsWidgetTestId.Row).map((r) => r.textContent);

describe("AutomationsWidget", () => {
  it("lists every automation when no scope is picked", () => {
    renderWithProviders(<AutomationsWidget {...setup()} />);
    expect(rows()).toEqual(["Alpha", "Beta", "gamma"]);
  });

  it("lists only the picked automations", () => {
    renderWithProviders(
      <AutomationsWidget {...setup({ widget: widget({ automationIds: ["beta", "gone"] }) })} />,
    );
    expect(rows()).toEqual(["Beta"]);
  });

  it("the toggle flips enabled through the update mutation", async () => {
    renderWithProviders(<AutomationsWidget {...setup()} />);
    const toggles = screen.getAllByTestId(ToggleTestId.Root);
    expect(toggles[1]).toHaveAttribute("aria-checked", "false");
    await userEvent.click(toggles[1]!);
    expect(d.mutate).toHaveBeenCalledWith({ params: { id: "beta" }, body: { enabled: true } });
    await userEvent.click(toggles[0]!);
    expect(d.mutate).toHaveBeenLastCalledWith({
      params: { id: "alpha" },
      body: { enabled: false },
    });
  });

  it("disables only the toggle whose mutation is pending", () => {
    d.pending = true;
    d.pendingId = "beta";
    renderWithProviders(<AutomationsWidget {...setup()} />);
    const toggles = screen.getAllByTestId(ToggleTestId.Root);
    expect(toggles.map((t) => (t as HTMLButtonElement).disabled)).toEqual([false, true, false]);
  });

  it("a row click opens the automation selection", async () => {
    const props = setup();
    renderWithProviders(<AutomationsWidget {...props} />);
    await userEvent.click(screen.getAllByTestId(AutomationsWidgetTestId.Row)[0]!);
    expect(props.onOpen).toHaveBeenCalledWith({
      kind: "automation",
      id: "alpha",
      widgetId: "w-auto",
      key: "w-auto:alpha",
      href: "/work/automations/alpha",
    });
  });

  it("shows the empty state without automations", () => {
    d.automations = [];
    renderWithProviders(<AutomationsWidget {...setup()} />);
    expect(screen.getByTestId(AutomationsWidgetTestId.Empty)).toHaveTextContent(
      "Žádné automatizace",
    );
  });

  it("settings write the pick into scope.automationIds", async () => {
    const onChange = vi.fn();
    const draft = widget();
    renderWithProviders(<AutomationsWidgetSettings draft={draft} onChange={onChange} />);
    const select = screen.getByTestId(AutomationsWidgetTestId.Select);
    await userEvent.click(within(select).getByTestId(DropdownTestId.Trigger));
    const option = screen
      .getAllByTestId(DropdownTestId.Option)
      .find((o) => o.textContent === "Beta");
    await userEvent.click(option!);
    expect(onChange).toHaveBeenCalledWith({ ...draft, scope: { automationIds: ["beta"] } });
  });
});
