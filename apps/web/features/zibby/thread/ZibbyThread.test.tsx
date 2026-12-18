import type { ChatMessage } from "@zibby/contracts";
import { ZibbySessionPanelTestId } from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen, within } from "../../../test/render";
import { LOG_MODE_STORAGE_KEY } from "../../runs/useLogMode";
import { ZibbyThread, type ZibbyThreadProps, ZibbyThreadTestId } from "./ZibbyThread";

const messages: ChatMessage[] = [
  { id: "m1", role: "assistant", text: "main reply", at: "2026-12-18T10:00:00.000Z" },
];

function renderThread(props: Partial<ZibbyThreadProps> = {}) {
  return renderWithProviders(
    <ZibbyThread
      creatingTaskFor={undefined}
      interruptedId={null}
      liveText=""
      liveToolEvents={[]}
      messages={messages}
      onCreateTask={vi.fn()}
      onPrompt={vi.fn()}
      origins={{}}
      streaming={false}
      thinking={false}
      {...props}
    />,
  );
}

const subagentEntries = [
  { kind: "tool" as const, name: "Bash", status: "started" as const, summary: "List files" },
  { kind: "tool" as const, name: "Bash", status: "ok" as const },
  { kind: "text" as const, text: "found **three** files" },
];

beforeEach(() => localStorage.removeItem(LOG_MODE_STORAGE_KEY));

describe("ZibbyThread — subagent view", () => {
  it("shows the open subagent's steps and output instead of the main thread", () => {
    localStorage.setItem(LOG_MODE_STORAGE_KEY, "full");
    const onLeaveSubagent = vi.fn();
    renderThread({
      onLeaveSubagent,
      subagent: {
        label: "research",
        entries: subagentEntries,
      },
    });
    expect(screen.queryByText("main reply")).toBeNull();
    expect(screen.getByText("three")).toBeInTheDocument();
    expect(screen.getByText("Bash")).toBeInTheDocument();
    expect(screen.getByText("List files")).toBeInTheDocument();
    expect(screen.getByText("research")).toBeInTheDocument();
    expect(screen.getByText("Zpráva půjde hlavní session")).toBeInTheDocument();

    const up = screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbBack);
    expect(up).toHaveTextContent("Zpět do hlavní session");
    fireEvent.click(up);
    expect(onLeaveSubagent).toHaveBeenCalledTimes(1);
  });

  it("an open subagent with no steps yet still shows its view, not the empty-thread hint", () => {
    renderThread({ messages: [], subagent: { label: "research", entries: [] } });
    expect(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbBack)).toBeInTheDocument();
  });

  it("renders the main thread when no subagent is open", () => {
    renderThread();
    expect(screen.getByText("main reply")).toBeInTheDocument();
    expect(screen.queryByTestId(ZibbySessionPanelTestId.BreadcrumbBack)).toBeNull();
  });

  it("focus mode folds the settled steps behind an expander; the toggle shows them again", () => {
    renderThread({ subagent: { label: "research", entries: subagentEntries } });
    expect(screen.getByText("three")).toBeInTheDocument();
    expect(screen.queryByText("List files")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /1 krok/ }));
    expect(screen.getByText("List files")).toBeInTheDocument();
  });
});

describe("ZibbyThread — focus toggle", () => {
  it("flips the shared log mode", () => {
    renderThread();
    const toggle = screen.getByTestId(ZibbyThreadTestId.FocusToggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(localStorage.getItem(LOG_MODE_STORAGE_KEY)).toBe("full");
    expect(screen.getByTestId(ZibbyThreadTestId.FocusToggle)).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});

describe("ZibbyThread — pending messages", () => {
  const queued = [
    { turnId: "q1", text: "first later", at: "2026-12-18T10:01:00.000Z" },
    { turnId: "q2", text: "second later", at: "2026-12-18T10:02:00.000Z" },
  ];

  it("shows each queued message as a pending bubble after the transcript; × removes it", () => {
    const onRemoveQueued = vi.fn();
    renderThread({ queued, onRemoveQueued, thinking: true });
    const pending = screen.getAllByTestId(ZibbyThreadTestId.Pending);
    expect(pending).toHaveLength(2);
    expect(pending[0]).toHaveTextContent("first later");
    expect(pending[0]).toHaveTextContent("Čeká");
    expect(pending[0]).toHaveAttribute("data-pending", "true");
    expect(pending[1]).toHaveTextContent("second later");
    expect(screen.queryByTestId(ZibbyThreadTestId.PendingSend)).toBeNull();
    fireEvent.click(within(pending[1]!).getByTestId(ZibbyThreadTestId.PendingRemove));
    expect(onRemoveQueued).toHaveBeenCalledWith("q2");
  });

  it("a held queue offers Send on the first pending bubble only", () => {
    const onResumeQueue = vi.fn();
    renderThread({ queued, queueHeld: true, onResumeQueue });
    const pending = screen.getAllByTestId(ZibbyThreadTestId.Pending);
    expect(within(pending[1]!).queryByTestId(ZibbyThreadTestId.PendingSend)).toBeNull();
    fireEvent.click(within(pending[0]!).getByTestId(ZibbyThreadTestId.PendingSend));
    expect(onResumeQueue).toHaveBeenCalledTimes(1);
  });

  it("a queue in an otherwise empty conversation shows the bubbles, not the empty hint", () => {
    renderThread({ messages: [], queued: [queued[0]!] });
    expect(screen.queryByTestId(ZibbyThreadTestId.Empty)).toBeNull();
    expect(screen.getByTestId(ZibbyThreadTestId.Pending)).toHaveTextContent("first later");
  });

  it("the subagent view still lists the pending messages", () => {
    renderThread({ queued, subagent: { label: "research", entries: [] } });
    expect(screen.getAllByTestId(ZibbyThreadTestId.Pending)).toHaveLength(2);
  });
});
