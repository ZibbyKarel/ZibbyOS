import { ZibbyPanelHeaderTestId } from "@zibby/design-system";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders as render, screen } from "../../test/render";
import { ZibbyComposePanel } from "./ZibbyComposePanel";

const openDetail = vi.fn();
vi.mock("../chat/ChatContext", () => ({ useChat: () => ({ openDetail }) }));
vi.mock("../knowledge/components/NoteDock", () => ({
  NotePanel: () => <div data-testid="note-panel-stub" />,
}));
vi.mock("../goals/components/NewGoalSheet", () => ({
  NewGoalBody: () => <div data-testid="goal-body-stub" />,
}));
vi.mock("../tasks", async () => {
  const { useContext } = await import("react");
  const { createContext } = await import("react");
  const Ctx = createContext<((ref: string) => void) | null>(null);
  return {
    TaskRunOpenerContext: Ctx,
    NewTaskSheetBody: ({
      preset,
      onDraftChange,
    }: {
      preset?: { text?: string };
      onDraftChange?: (t: string) => void;
    }) => {
      const openRun = useContext(Ctx);
      return (
        <button
          data-testid="form-stub"
          onClick={() => openRun?.("run-1")}
          onFocus={() => onDraftChange?.("typed draft")}
          type="button"
        >
          {preset?.text}
        </button>
      );
    },
  };
});

const props = (compose: Parameters<typeof ZibbyComposePanel>[0]["compose"]) => ({
  compose,
  full: false,
  onToggleFull: vi.fn(),
  onClose: vi.fn(),
});

describe("ZibbyComposePanel", () => {
  it("hosts the new-task form with the preset and opens the created run in the slot", () => {
    render(<ZibbyComposePanel {...props({ kind: "task", preset: { text: "hello" } })} />);
    const form = screen.getByTestId("form-stub");
    expect(form).toHaveTextContent("hello");
    fireEvent.click(form);
    expect(openDetail).toHaveBeenCalledWith(expect.objectContaining({ kind: "run", id: "run-1" }));
  });

  it("hosts the note editor", () => {
    render(<ZibbyComposePanel {...props({ kind: "note" })} />);
    expect(screen.getByTestId("note-panel-stub")).toBeInTheDocument();
  });

  it("hosts the new-goal form", () => {
    render(<ZibbyComposePanel {...props({ kind: "goal" })} />);
    expect(screen.getByTestId("goal-body-stub")).toBeInTheDocument();
  });

  it("expand toggles full", () => {
    const p = props({ kind: "note" });
    render(<ZibbyComposePanel {...p} />);
    fireEvent.click(screen.getByTestId(ZibbyPanelHeaderTestId.Full));
    expect(p.onToggleFull).toHaveBeenCalled();
  });

  it("keeps the typed brief across a close and re-seeds it on reopen", () => {
    const first = render(<ZibbyComposePanel {...props({ kind: "task" })} />);
    fireEvent.focus(screen.getByTestId("form-stub"));
    first.unmount();
    render(<ZibbyComposePanel {...props({ kind: "task" })} />);
    expect(screen.getByTestId("form-stub")).toHaveTextContent("typed draft");
  });

  it("an issue preset wins over a stale draft", () => {
    const issue = { id: "i1" } as never;
    render(<ZibbyComposePanel {...props({ kind: "task", preset: { issue } })} />);
    expect(screen.getByTestId("form-stub")).toHaveTextContent("");
  });

  it("a submit clears the draft so the next form starts empty", () => {
    const first = render(<ZibbyComposePanel {...props({ kind: "task" })} />);
    expect(screen.getByTestId("form-stub")).toHaveTextContent("typed draft");
    fireEvent.click(screen.getByTestId("form-stub"));
    first.unmount();
    render(<ZibbyComposePanel {...props({ kind: "task" })} />);
    expect(screen.getByTestId("form-stub")).toHaveTextContent("");
  });
});
