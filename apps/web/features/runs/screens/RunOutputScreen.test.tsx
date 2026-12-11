import userEvent from "@testing-library/user-event";
import { SourceEditorTestId } from "@zibby/design-system";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import type { RunView } from "../run";
import { RunOutputScreen, RunOutputScreenTestId } from "./RunOutputScreen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../mutations", () => ({
  useOpenTaskRunFolderMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { hooks } = vi.hoisted(() => ({
  hooks: {
    run: undefined as RunView | undefined,
    content: "",
    files: [] as { path: string; kind: "file" | "dir"; size: number; modifiedAt: string }[],
    artifacts: {} as Record<string, string>,
  },
}));
vi.mock("../queries/useTaskRunQuery", () => ({
  useTaskRunQuery: () => ({ data: hooks.run, isPending: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../queries/useRunArtifactQuery", () => ({
  useRunArtifactQuery: (_runId: string, name: string, enabled: boolean) => {
    const content = hooks.artifacts[name] ?? hooks.content;
    // A name outside `artifacts` (when any are set) 404s like an off-allowlist artifact.
    const missing = Object.keys(hooks.artifacts).length > 0 && !(name in hooks.artifacts);
    return {
      data: enabled && !missing ? { content } : undefined,
      isPending: false,
      isLoading: false,
      isError: enabled && missing,
    };
  },
}));
vi.mock("../queries/useTaskRunFilesQuery", () => ({
  useTaskRunFilesQuery: (_runId: string, enabled: boolean) => ({
    data: enabled ? { entries: hooks.files, truncated: false } : undefined,
  }),
}));

const workflowRun = (outputArtifactName: string) =>
  ({
    runId: "r_1",
    kind: "workflow",
    owner: "delivery",
    status: "done",
    startedAt: "2026-12-01T10:00:00Z",
    outputArtifactName,
  }) as RunView;

afterEach(() => {
  vi.restoreAllMocks();
  hooks.files = [];
  hooks.artifacts = {};
});

const file = (path: string, size = 10) => ({
  path,
  kind: "file" as const,
  size,
  modifiedAt: "2026-12-01T10:00:00Z",
});

describe("RunOutputScreen", () => {
  it("switches a Markdown output between preview and line-numbered source", async () => {
    hooks.run = workflowRun("report.md");
    hooks.content = "# Title\n\nBody";
    render(<RunOutputScreen runId="r_1" />);
    expect(screen.getByRole("heading", { name: "Title" })).toBeInTheDocument();
    expect(screen.queryByTestId(SourceEditorTestId.Root)).not.toBeInTheDocument();

    const toggle = screen.getByTestId(RunOutputScreenTestId.ViewSwitch);
    await userEvent.click(toggle.querySelectorAll("button")[1]!);
    expect(screen.getByTestId(SourceEditorTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(`${SourceEditorTestId.LineNumber}-3`)).toBeInTheDocument();
  });

  it("downloads the loaded content as a file without a new request", async () => {
    hooks.run = workflowRun("out.ts");
    hooks.content = "export const a = 1;";
    const createUrl = vi.fn(() => "blob:x");
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<RunOutputScreen runId="r_1" />);
    // Code output: no preview/source switch.
    expect(screen.queryByTestId(RunOutputScreenTestId.ViewSwitch)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(RunOutputScreenTestId.Download));
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("out.ts");
    expect(revoke).toHaveBeenCalledWith("blob:x");
  });

  it("lists the run's files, marks its output and shows a picked file on the right", async () => {
    hooks.run = workflowRun("report.md");
    hooks.files = [
      file("output/report.md"),
      file("02-plan/plan.md", 2048),
      file("book/cover.png"),
      file("notes/data.csv"),
    ];
    hooks.artifacts = { "report.md": "# Report", "plan.md": "# The plan" };
    render(<RunOutputScreen runId="r_1" />);
    const list = screen.getByTestId(RunOutputScreenTestId.Files);
    expect(list).toHaveTextContent("2.0 KB");
    expect(screen.getByRole("heading", { name: "Report" })).toBeInTheDocument();

    await userEvent.click(screen.getByTestId(`${RunOutputScreenTestId.File}-02-plan/plan.md`));
    expect(screen.getByRole("heading", { name: "The plan" })).toBeInTheDocument();

    await userEvent.click(screen.getByTestId(`${RunOutputScreenTestId.File}-book/cover.png`));
    expect(screen.getByTestId(RunOutputScreenTestId.Preview)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId(`${RunOutputScreenTestId.File}-notes/data.csv`));
    expect(screen.getByTestId(RunOutputScreenTestId.Unreadable)).toBeInTheDocument();
  });

  it("shows no file list for an agent run", () => {
    hooks.run = { ...workflowRun("x.md"), kind: "agent" } as RunView;
    hooks.files = [file("a.md")];
    render(<RunOutputScreen runId="r_1" />);
    expect(screen.queryByTestId(RunOutputScreenTestId.Files)).not.toBeInTheDocument();
  });
});
