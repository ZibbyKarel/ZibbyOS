import { renderWithProviders as render, screen, within } from "../../../test/render";
import { FilePreviewTestId, MarkdownTestId } from "@zibby/design-system";
import { describe, expect, it, vi } from "vitest";
import type { RunView } from "../run";
import { RunInputView, RunInputViewTestId } from "./RunInputView";

vi.mock("../../../state/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../state/api")>()),
  API_URL: "http://api.test",
}));

// The sent-turn highlighter reads the agent/workflow/… catalogs; stub it with the
// real `mentionRanges` over a fixed catalog so the test stays query-free.
vi.mock("../../tasks/hooks/useMentionHighlighter", async () => {
  const { mentionRanges, ALL_TRIGGERS } =
    await import("../../tasks/components/CommandLine/mentionRanges");
  const known = [
    { trigger: "@" as const, name: "Builder", tone: "accent" as const },
    { trigger: "#" as const, name: "zibby", tone: "push" as const },
  ];
  return {
    useMentionHighlighter: () => (text: string) => mentionRanges(text, known, ALL_TRIGGERS),
  };
});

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
  taskText: "Fix the **login** flow",
  attachmentSetId: "set_1",
  attachments: [
    { name: "spec file.pdf", size: 100 },
    { name: "notes.md", size: 50 },
  ],
};

describe("RunInputView", () => {
  it("renders the task text and an openable link per attachment", () => {
    render(<RunInputView run={run} />);
    expect(screen.getByTestId(RunInputViewTestId.Root)).toHaveTextContent("Fix the login flow");
    const rows = screen.getAllByTestId(RunInputViewTestId.Attachment);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByTestId(FilePreviewTestId.Link)).toHaveAttribute(
      "href",
      "http://api.test/api/tasks/attachments/set_1/spec%20file.pdf",
    );
  });

  it("stretches: no max-width on the root, no capped scroll box", () => {
    const { container } = render(<RunInputView run={run} />);
    const root = screen.getByTestId(RunInputViewTestId.Root);
    expect(root.getAttribute("style") ?? "").not.toMatch(/max-width/);
    const capped = Array.from(container.querySelectorAll<HTMLElement>("[style]")).filter((e) =>
      /max-height:\s*480px/.test(e.getAttribute("style") ?? ""),
    );
    expect(capped).toHaveLength(0);
  });

  it("keeps attachments read-only without an attachment set id", () => {
    render(<RunInputView run={{ ...run, attachmentSetId: undefined }} />);
    expect(screen.getAllByTestId(RunInputViewTestId.Attachment)).toHaveLength(2);
    expect(screen.queryByTestId(FilePreviewTestId.Link)).not.toBeInTheDocument();
  });

  it("highlights the brief's mentions as the composer did", () => {
    render(<RunInputView run={{ ...run, taskText: "Ask @Builder to fix #zibby" }} />);
    const marks = screen.getAllByTestId(MarkdownTestId.Mark);
    expect(marks.map((m) => m.textContent)).toEqual(["@Builder", "#zibby"]);
  });

  it("shows nothing for a loop run whose prompt is just 'iterace N'", () => {
    render(
      <RunInputView run={{ ...run, kind: "loop", taskText: undefined, prompt: "iterace 3" }} />,
    );
    expect(screen.queryByTestId(MarkdownTestId.Root)).not.toBeInTheDocument();
  });

  const planner: RunView = { ...run, kind: "agent", taskText: undefined, prompt: "PLAN IT" };

  it("shows the run prompt when there is no task text", () => {
    render(<RunInputView run={planner} />);
    expect(screen.getByTestId(RunInputViewTestId.Root)).toHaveTextContent("PLAN IT");
  });

  it("prefers taskText over prompt", () => {
    render(<RunInputView run={{ ...planner, taskText: "TASK TEXT" }} />);
    const root = screen.getByTestId(RunInputViewTestId.Root);
    expect(root).toHaveTextContent("TASK TEXT");
    expect(root).not.toHaveTextContent("PLAN IT");
  });

  it("escapes html in the prompt", () => {
    render(<RunInputView run={{ ...planner, prompt: "<b>x</b>" }} />);
    const root = screen.getByTestId(RunInputViewTestId.Root);
    expect(root.querySelector("b")).toBeNull();
    expect(root).toHaveTextContent("<b>x</b>");
  });

  it("does not show a workflow's progress prompt", () => {
    render(<RunInputView run={{ ...planner, kind: "workflow", prompt: "fáze: build" }} />);
    expect(screen.getByTestId(RunInputViewTestId.Root)).not.toHaveTextContent("fáze");
  });
});
