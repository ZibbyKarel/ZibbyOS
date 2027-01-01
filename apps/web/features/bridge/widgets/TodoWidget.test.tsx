import { PaperSheetTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderWithProviders, screen, within } from "../../../test/render";
import { CommandLineTestId } from "../../tasks/components/CommandLine/CommandLine";
import type { BridgeWidget } from "../grid/layout";
import type { BridgeWidgetProps } from "./registry";
import { TodoWidget, TodoWidgetTestId } from "./TodoWidget";

const d = vi.hoisted(() => ({
  items: [] as unknown[],
  pending: false,
  push: vi.fn(),
  openNewTask: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: d.push, replace: vi.fn() }) }));
vi.mock("../../tasks", () => ({ useNewTask: () => ({ open: d.openNewTask }) }));
vi.mock("../../todo/queries", () => ({
  useTodoQuery: () => ({ data: { items: d.items }, isPending: d.pending }),
}));
vi.mock("../../todo/mutations", () => ({
  useCreateTodoMutation: () => ({ mutate: d.create, isPending: false }),
  useDeleteTodoMutation: () => ({ mutate: d.remove, isPending: false }),
}));
// The composer's `@` / `#` / `/` sources.
vi.mock("../../agents", () => ({
  useAgentsQuery: () => ({ data: [{ id: "koder", name: "Kodér", instructions: "x" }] }),
}));
vi.mock("../../workflows", () => ({ useWorkflowsQuery: () => ({ data: [] }) }));
vi.mock("../../departments/queries/useDepartmentsQuery", () => ({
  useDepartmentsQuery: () => ({ data: [] }),
}));
vi.mock("../../teams", () => ({ useTeamsQuery: () => ({ data: [] }) }));
vi.mock("../../companies", () => ({
  useCompaniesQuery: () => ({ data: [{ id: "acme", name: "Acme" }] }),
}));
vi.mock("../../projects", () => ({
  useProjectsQuery: () => ({ data: [{ id: "zibby", name: "Zibby Web", path: "/work/zibby" }] }),
}));
vi.mock("../../skills", () => ({ useSkillsQuery: () => ({ data: [] }) }));

const widget: BridgeWidget = { id: "w-todo", type: "todo", x: 0, y: 0, w: 4, h: 8 };
const props = (over: Partial<BridgeWidgetProps> = {}): BridgeWidgetProps => ({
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

const item = (id: string, text: string) => ({ id, text, createdAt: "2026-10-24T10:00:00.000Z" });

afterEach(() => {
  vi.clearAllMocks();
  d.items = [];
  d.pending = false;
});

describe("TodoWidget", () => {
  it("renders the rows (oldest first) above the composer, with no project select", () => {
    d.items = [item("todo_1", "First"), item("todo_2", "Second")];
    renderWithProviders(<TodoWidget {...props({ adding: true })} />);
    const rows = screen.getAllByTestId(PaperSheetTestId.Line);
    expect(rows[0]).toHaveTextContent("First");
    expect(rows[1]).toHaveTextContent("Second");
    const composer = screen.getByTestId(CommandLineTestId.Input);
    expect(rows[1]?.compareDocumentPosition(composer)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByTestId(CommandLineTestId.Attach)).toBeNull();
  });

  it("adds a note with its mention tokens, and never submits blank text", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TodoWidget {...props({ adding: true })} />);
    await user.click(screen.getByTestId(TodoWidgetTestId.Add));
    await user.type(screen.getByTestId(CommandLineTestId.Input), "   ");
    await user.click(screen.getByTestId(TodoWidgetTestId.Add));
    expect(d.create).not.toHaveBeenCalled();

    await user.clear(screen.getByTestId(CommandLineTestId.Input));
    await user.type(screen.getByTestId(CommandLineTestId.Input), "ship it @Kod");
    await user.click(screen.getByTestId(`${CommandLineTestId.MentionItem}-agent-koder`));
    await user.type(screen.getByTestId(CommandLineTestId.Input), "for #Ac");
    await user.click(screen.getByTestId(`${CommandLineTestId.MentionItem}-company-acme`));
    await user.click(screen.getByTestId(TodoWidgetTestId.Add));
    expect(d.create).toHaveBeenCalledTimes(1);
    expect(d.create.mock.calls[0]?.[0]).toEqual({ body: { text: "ship it @Kodér for #Acme" } });
  });

  it("keeps the typed note when the POST fails and clears it on success", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TodoWidget {...props({ adding: true })} />);
    const input = screen.getByTestId(CommandLineTestId.Input);
    await user.type(input, "keep me");
    await user.click(screen.getByTestId(TodoWidgetTestId.Add));
    expect(d.create).toHaveBeenCalledTimes(1);
    // 409 / network error: onSuccess never fires.
    expect(screen.getByTestId(CommandLineTestId.Input)).toHaveValue("keep me");

    const opts = d.create.mock.calls[0]?.[1] as { onSuccess: () => void };
    act(() => opts.onSuccess());
    expect(screen.getByTestId(CommandLineTestId.Input)).toHaveValue("");
  });

  it("lists every source of a merged item in one row, opening a picked one detached", async () => {
    d.items = [
      {
        ...item("todo_1", "Merged"),
        sources: [
          {
            url: "https://t.slack.com/archives/C1/p1",
            author: "Jana Testová",
            channel: "#general",
            at: "2026-10-24T09:30:00.000Z",
          },
          { url: "https://t.slack.com/archives/C2/p2" },
        ],
      },
    ];
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const user = userEvent.setup();
    renderWithProviders(<TodoWidget {...props()} />);
    expect(screen.getAllByTestId(PaperSheetTestId.Line)).toHaveLength(1);
    expect(screen.queryByTestId(TodoWidgetTestId.OpenInSlack)).toBeNull();
    const trigger = screen.getByTestId(TodoWidgetTestId.Sources);
    expect(trigger).toHaveAccessibleName("Zdrojové zprávy (2)");
    await user.click(trigger);
    expect(screen.getByText(/^Jana Testová · #general · .+/)).toBeInTheDocument();
    await user.click(screen.getByText("t.slack.com/archives/C2/p2"));
    expect(open).toHaveBeenCalledWith(
      "https://t.slack.com/archives/C2/p2",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("shows an Open in Slack button for one source, or a legacy sourceUrl item", async () => {
    d.items = [
      { ...item("todo_1", "One"), sources: [{ url: "https://t.slack.com/archives/C1/p1" }] },
      { ...item("todo_2", "Legacy"), sourceUrl: "https://t.slack.com/archives/C3/p3" },
      item("todo_3", "Plain"),
    ];
    renderWithProviders(<TodoWidget {...props()} />);
    expect(screen.getAllByTestId(TodoWidgetTestId.OpenInSlack)).toHaveLength(2);
    expect(screen.queryByTestId(TodoWidgetTestId.Sources)).toBeNull();
  });

  it("shows an Open in Slack button only for items with a sourceUrl, opening it detached", async () => {
    d.items = [
      { ...item("todo_1", "Linked"), sourceUrl: "https://t.slack.com/archives/C1/p1" },
      item("todo_2", "Plain"),
    ];
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const user = userEvent.setup();
    renderWithProviders(<TodoWidget {...props()} />);
    const buttons = screen.getAllByTestId(TodoWidgetTestId.OpenInSlack);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName("Otevřít ve Slacku");
    await user.click(buttons[0] as HTMLElement);
    expect(open).toHaveBeenCalledWith(
      "https://t.slack.com/archives/C1/p1",
      "_blank",
      "noopener,noreferrer",
    );
    expect(d.push).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("Delete calls DELETE for that id only and fires nothing else", async () => {
    d.items = [item("todo_1", "First"), item("todo_2", "Second")];
    const user = userEvent.setup();
    const p = props();
    renderWithProviders(<TodoWidget {...p} />);
    const second = screen.getAllByTestId(PaperSheetTestId.Line)[1] as HTMLElement;
    await user.click(within(second).getByTestId(TodoWidgetTestId.Delete));
    expect(d.remove).toHaveBeenCalledTimes(1);
    expect(d.remove).toHaveBeenCalledWith({ params: { id: "todo_2" } });
    expect(d.push).not.toHaveBeenCalled();
    expect(p.onOpen).not.toHaveBeenCalled();
  });

  it("Implement opens the new-task sheet with text, derived title and todo id", async () => {
    const text = "Fix a&b #Zibby\nsecond line";
    d.items = [item("todo_9", text)];
    const user = userEvent.setup();
    const p = props();
    renderWithProviders(<TodoWidget {...p} />);
    await user.click(screen.getByTestId(TodoWidgetTestId.Implement));
    expect(d.openNewTask).toHaveBeenCalledWith({
      text,
      title: "Fix a&b #Zibby",
      todo: "todo_9",
    });
    expect(d.remove).not.toHaveBeenCalled();
    expect(p.onOpen).not.toHaveBeenCalled();
  });

  it("counts the items and reports non-empty", () => {
    d.items = [item("todo_1", "A"), item("todo_2", "B")];
    const p = props();
    renderWithProviders(<TodoWidget {...p} />);
    expect(p.onCountChange).toHaveBeenLastCalledWith({ count: 2, you: 0, loading: false });
    expect(p.onEmptyChange).toHaveBeenLastCalledWith(false);
  });

  it("shows a handled note checked, linking its task, without Implement and uncounted", async () => {
    const handled = { taskId: "task_9", at: "2027-01-01T00:00:00.000Z" };
    d.items = [item("todo_1", "Open"), { ...item("todo_2", "Done"), handled }];
    const p = props();
    renderWithProviders(<TodoWidget {...p} />);
    const row = screen.getByRole("checkbox", { name: "Odbaveno: Done" });
    expect(row).toBeChecked();
    expect(screen.getByTestId(TodoWidgetTestId.HandledTask)).toHaveAttribute(
      "href",
      "/work/tasks/task_9",
    );
    expect(screen.getAllByTestId(TodoWidgetTestId.Implement)).toHaveLength(1);
    expect(p.onCountChange).toHaveBeenLastCalledWith({ count: 1, you: 0, loading: false });
    await userEvent.click(row);
    expect(d.remove).toHaveBeenCalledWith({ params: { id: "todo_2" } });
  });

  it("ticking the checkbox completes the note (same DELETE as the trash button)", async () => {
    d.items = [item("todo_1", "First"), item("todo_2", "Second")];
    const user = userEvent.setup();
    const p = props();
    renderWithProviders(<TodoWidget {...p} />);
    await user.click(screen.getByRole("checkbox", { name: "Hotovo: „Second“" }));
    expect(d.remove).toHaveBeenCalledTimes(1);
    expect(d.remove).toHaveBeenCalledWith({ params: { id: "todo_2" } });
    expect(p.onOpen).not.toHaveBeenCalled();
  });

  it("with no items only the add row shows and the widget never collapses", () => {
    const p = props();
    renderWithProviders(<TodoWidget {...p} />);
    expect(p.onCountChange).toHaveBeenLastCalledWith({ count: 0, you: 0, loading: false });
    expect(p.onEmptyChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId(PaperSheetTestId.Line)).toBeNull();
    expect(screen.getByTestId(PaperSheetTestId.Add)).toBeInTheDocument();
    expect(screen.getByTestId(CommandLineTestId.Input)).toBeInTheDocument();
  });

  it("composer is one line tall and grows to at most 3 rows", async () => {
    renderWithProviders(<TodoWidget {...props({ adding: true })} />);
    const input = screen.getByTestId(CommandLineTestId.Input);
    expect(input).toHaveAttribute("rows", "1");
    await userEvent.type(
      input,
      "a{Shift>}{Enter}{/Shift}b{Shift>}{Enter}{/Shift}c{Shift>}{Enter}{/Shift}d",
    );
    expect(input).toHaveAttribute("rows", "3");
  });
});
