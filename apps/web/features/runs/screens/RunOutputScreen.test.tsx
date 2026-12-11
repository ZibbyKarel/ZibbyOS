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
  hooks: { run: undefined as RunView | undefined, content: "" },
}));
vi.mock("../queries/useTaskRunQuery", () => ({
  useTaskRunQuery: () => ({ data: hooks.run, isPending: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("../queries/useRunArtifactQuery", () => ({
  useRunArtifactQuery: (_runId: string, _name: string, enabled: boolean) => ({
    data: enabled ? { content: hooks.content } : undefined,
    isPending: false,
    isLoading: false,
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

afterEach(() => vi.restoreAllMocks());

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
});
