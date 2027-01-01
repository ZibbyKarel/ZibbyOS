import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPendingDelete } from "../../components/Toaster/undoableDelete";
import type { Automation } from "@zibby/contracts";
import userEvent from "@testing-library/user-event";
import { AutomationRunFormTestId } from "./components/AutomationRunForm";
import { NewTaskProvider } from "../tasks";
import { renderWithProviders, screen } from "../../test/render";
import { AutomationFiresTestId } from "./components/AutomationFires";
import { AutomationDetailScreenTestId, DetailScreen } from "./DetailScreen";
import { MarkdownEditorTestId } from "@zibby/design-system";
import { DetailLayoutTestId } from "../../components/DetailLayout/DetailLayout";

/** The Run button opens the shared new-task sheet, so every render needs its provider. */
const render = (ui: ReactElement) => renderWithProviders(<NewTaskProvider>{ui}</NewTaskProvider>);

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const legacyAutomation: Automation = {
  id: "on-file",
  name: "Po události",
  trigger: { type: "event", events: ["file.created", "pr.opened"] },
  // A briefing target predates the `task` shape (Phase 116b) — the detail page
  // falls back to a minimal schedule-only editor for it rather than crashing.
  target: { type: "briefing" },
  enabled: true,
  system: false,
};

const systemAutomation: Automation = {
  id: "memory-distill",
  name: "Destilace paměti",
  trigger: { type: "cron", expr: "0 3 * * *" },
  target: { type: "memory-distill" },
  enabled: true,
  system: true,
};

const taskAutomation: Automation = {
  id: "check-prs",
  name: "Zkontroluj PR",
  trigger: { type: "cron", expr: "0 8 * * *" },
  target: {
    type: "task",
    text: "Zkontroluj otevřené PR",
    target: { kind: "agent", id: "builder", name: "Builder", glyph: "hammer" },
    attachmentSetId: "set-1",
  },
  enabled: true,
  system: false,
};

const { hooks } = vi.hoisted(() => ({
  hooks: {
    automation: { data: undefined as unknown, isPending: false, isError: false, refetch: vi.fn() },
    update: vi.fn(),
    del: vi.fn(),
    trigger: vi.fn(),
    machine: { data: undefined as unknown },
  },
}));

vi.mock("./queries", () => ({
  useAutomationQuery: () => hooks.automation,
  getAutomationsQueryKey: () => ["automations"],
  useAutomationFiresQuery: () => ({ data: [], isPending: false }),
}));
vi.mock("../machine", () => ({ useMachineConfigQuery: () => hooks.machine }));
vi.mock("./mutations", () => ({
  useUpdateAutomationMutation: () => ({ mutate: hooks.update, isPending: false }),
  useDeleteAutomationMutation: () => ({ mutateAsync: hooks.del, isPending: false }),
  useTriggerAutomationMutation: () => ({ mutate: hooks.trigger, isPending: false }),
}));
describe("automations DetailScreen (N4f grammar)", () => {
  beforeEach(() => {
    push.mockClear();
    hooks.update.mockClear();
    hooks.del.mockClear();
    hooks.trigger.mockClear();
    hooks.machine = { data: undefined };
    hooks.automation = {
      data: legacyAutomation,
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    };
  });

  describe("legacy (non-task, non-system) target — schedule-only fallback", () => {
    it("Save persists the schedule + name/description — the retired target picker never comes back", async () => {
      render(<DetailScreen automationId="on-file" />);
      await userEvent.click(screen.getByTestId(AutomationDetailScreenTestId.Save));
      expect(hooks.update).toHaveBeenCalledTimes(1);
      const body = hooks.update.mock.calls[0]![0].body;
      expect(Object.keys(body)).toEqual(["trigger", "name", "description"]);
      expect(body.trigger).toEqual({ type: "event", events: ["file.created", "pr.opened"] });
    });
  });

  it("shows no save indicator for the pristine loaded legacy automation", () => {
    render(<DetailScreen automationId="on-file" />);
    expect(screen.queryByTestId(DetailLayoutTestId.SaveState)).not.toBeInTheDocument();
  });

  it("renders the fire history panel below the editor (todo-4)", () => {
    render(<DetailScreen automationId="on-file" />);
    expect(screen.getByTestId(AutomationFiresTestId.List)).toBeInTheDocument();
  });

  it("Run now fires the trigger mutation from the top-right", async () => {
    render(<DetailScreen automationId="on-file" />);
    await userEvent.click(screen.getByTestId(AutomationDetailScreenTestId.Run));
    await userEvent.click(screen.getByTestId(AutomationRunFormTestId.Run));
    expect(hooks.trigger).toHaveBeenCalledWith(
      { params: { id: "on-file" }, body: {} },
      expect.anything(),
    );
  });

  it("Delete needs no dialog: back to the list at once, the DELETE deferred to the undo window", async () => {
    hooks.del.mockResolvedValue({ status: 204 });
    render(<DetailScreen automationId="on-file" />);
    await userEvent.click(screen.getByTestId(AutomationDetailScreenTestId.Delete));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(push).toHaveBeenCalledWith("/work/automations");
    expect(hooks.del).not.toHaveBeenCalled();
    flushPendingDelete();
    expect(hooks.del).toHaveBeenCalledWith({
      params: { id: "on-file" },
      fetchOptions: { keepalive: true },
    });
  });

  describe("system automation", () => {
    beforeEach(() => {
      hooks.automation = {
        data: systemAutomation,
        isPending: false,
        isError: false,
        refetch: vi.fn(),
      };
    });

    it("Save persists ONLY the schedule (trigger) — never target/name/enabled", async () => {
      render(<DetailScreen automationId="memory-distill" />);
      await userEvent.click(screen.getByTestId(AutomationDetailScreenTestId.Save));
      expect(hooks.update).toHaveBeenCalledTimes(1);
      const call = hooks.update.mock.calls[0]![0];
      expect(call.params).toEqual({ id: "memory-distill" });
      expect(Object.keys(call.body)).toEqual(["trigger"]);
      expect(call.body.trigger).toEqual({ type: "cron", expr: "0 3 * * *" });
    });

    it("offers no Delete affordance (the server 409s it anyway)", () => {
      render(<DetailScreen automationId="memory-distill" />);
      expect(screen.queryByTestId(AutomationDetailScreenTestId.Delete)).toBeNull();
    });
  });

  describe("task automation — the Markdown edit surface", () => {
    beforeEach(() => {
      hooks.automation = {
        data: taskAutomation,
        isPending: false,
        isError: false,
        refetch: vi.fn(),
      };
    });

    it("shows no save indicator for the pristine loaded task automation", () => {
      render(<DetailScreen automationId="check-prs" />);
      expect(screen.queryByTestId(DetailLayoutTestId.SaveState)).not.toBeInTheDocument();
    });

    it("seeds the Markdown editor with the stored text", () => {
      render(<DetailScreen automationId="check-prs" />);
      expect(screen.getByTestId(MarkdownEditorTestId.Control)).toHaveValue(
        "Zkontroluj otevřené PR",
      );
    });

    it("Save persists the edited Markdown, keeping target + attachmentSetId, and the text stays in the editor", async () => {
      const user = userEvent.setup();
      render(<DetailScreen automationId="check-prs" />);
      const input = screen.getByTestId(MarkdownEditorTestId.Control);
      await user.clear(input);
      await user.type(input, "## Zkontroluj i draft PR");
      await user.click(screen.getByTestId(AutomationDetailScreenTestId.Save));

      expect(hooks.update).toHaveBeenCalledTimes(1);
      const call = hooks.update.mock.calls[0]![0];
      expect(call.params).toEqual({ id: "check-prs" });
      expect(call.body.target).toEqual({
        ...taskAutomation.target,
        text: "## Zkontroluj i draft PR",
      });
      expect(call.body).not.toHaveProperty("enabled");
      expect(call.body.trigger).toEqual({ type: "cron", expr: expect.any(String) });
      expect(screen.getByTestId(MarkdownEditorTestId.Control)).toHaveValue(
        "## Zkontroluj i draft PR",
      );
    });

    it("saves the edited name + description alongside the text", async () => {
      const user = userEvent.setup();
      render(<DetailScreen automationId="check-prs" />);
      const name = screen.getByTestId(AutomationDetailScreenTestId.Name);
      await user.clear(name);
      await user.type(name, "Revize PR");
      await user.type(screen.getByTestId(AutomationDetailScreenTestId.Description), "Denní revize");
      await user.click(screen.getByTestId(AutomationDetailScreenTestId.Save));

      const call = hooks.update.mock.calls[0]![0];
      expect(call.body.name).toBe("Revize PR");
      expect(call.body.description).toBe("Denní revize");
    });
  });

  describe("enable toggle (todo-35)", () => {
    it("toggles a task automation off with its own PATCH { enabled } only", async () => {
      hooks.automation = { ...hooks.automation, data: taskAutomation };
      render(<DetailScreen automationId="check-prs" />);
      const toggle = screen.getByTestId(AutomationDetailScreenTestId.Toggle);
      expect(toggle).toBeChecked();
      expect(screen.getByText("aktivní")).toBeInTheDocument();
      await userEvent.click(toggle);
      expect(hooks.update).toHaveBeenCalledTimes(1);
      expect(hooks.update.mock.calls[0]![0]).toEqual({
        params: { id: "check-prs" },
        body: { enabled: false },
      });
    });

    it("a disabled automation shows vypnuto and toggles on", async () => {
      hooks.automation = { ...hooks.automation, data: { ...taskAutomation, enabled: false } };
      render(<DetailScreen automationId="check-prs" />);
      expect(screen.getByTestId(AutomationDetailScreenTestId.Toggle)).not.toBeChecked();
      expect(screen.getByText("vypnuto")).toBeInTheDocument();
      await userEvent.click(screen.getByTestId(AutomationDetailScreenTestId.Toggle));
      expect(hooks.update.mock.calls[0]![0].body).toEqual({ enabled: true });
    });

    it("a system automation can be toggled too — body carries enabled only", async () => {
      hooks.automation = { ...hooks.automation, data: systemAutomation };
      render(<DetailScreen automationId="memory-distill" />);
      await userEvent.click(screen.getByTestId(AutomationDetailScreenTestId.Toggle));
      expect(Object.keys(hooks.update.mock.calls[0]![0].body)).toEqual(["enabled"]);
    });

    it("locks the toggle for an automation of a company not armed on this machine", () => {
      hooks.automation = { ...hooks.automation, data: { ...taskAutomation, companyId: "acme" } };
      hooks.machine = { data: { companies: ["other"] } };
      render(<DetailScreen automationId="check-prs" />);
      expect(screen.getByTestId(AutomationDetailScreenTestId.Toggle)).toBeDisabled();
    });

    it("keeps the toggle enabled when the machine arms the automation's company", () => {
      hooks.automation = { ...hooks.automation, data: { ...taskAutomation, companyId: "acme" } };
      hooks.machine = { data: { companies: ["acme"] } };
      render(<DetailScreen automationId="check-prs" />);
      expect(screen.getByTestId(AutomationDetailScreenTestId.Toggle)).not.toBeDisabled();
    });

    it("toggling does not dirty the Save draft (enabled is not in the task body)", () => {
      hooks.automation = { ...hooks.automation, data: taskAutomation };
      // Same wrapper + same element types at every level: a rerender (fresh element, so
      // React does not bail out), not a remount — the mount-time baseline stays in force.
      const { rerender } = render(<DetailScreen automationId="check-prs" />);
      hooks.automation = { ...hooks.automation, data: { ...taskAutomation, enabled: false } };
      rerender(
        <NewTaskProvider>
          <DetailScreen automationId="check-prs" />
        </NewTaskProvider>,
      );
      expect(screen.getByTestId(AutomationDetailScreenTestId.Toggle)).not.toBeChecked();
      expect(screen.queryByTestId(DetailLayoutTestId.SaveState)).not.toBeInTheDocument();
    });
  });
});
