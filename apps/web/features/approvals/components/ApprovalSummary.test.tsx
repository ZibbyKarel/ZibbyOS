import { renderWithProviders as render, screen } from "../../../test/render";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { selectionFor } from "../../bridge/components/sheets/sheetTypes";
import { ApprovalSummary } from "./ApprovalSummary";

const { open, remote } = vi.hoisted(() => ({ open: vi.fn(), remote: { on: false } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../../runs/mutations", () => ({
  useOpenTaskRunFolderMutation: () => ({ mutate: open }),
}));
vi.mock("../../remote/useDesktopBridge", () => ({ useIsRemoteMode: () => remote.on }));

const item = (id: string) => screen.getByTestId(`metric-strip-item-${id}`);

describe("ApprovalSummary", () => {
  beforeEach(() => {
    open.mockClear();
    remote.on = false;
  });

  it("links the PR out and opens folder and file through the mutation", async () => {
    render(
      <ApprovalSummary
        cells={[
          { id: "action", value: "git.push" },
          { id: "pr", label: "#42", url: "https://github.com/a/b/pull/42" },
          {
            id: "artifacts",
            runId: "run-1",
            folderPath: "/tmp/r",
            filePath: "/tmp/r/out.md",
            artifactName: "out.md",
            producedName: "plan.md",
          },
        ]}
      />,
    );
    expect(item("pr").querySelector("a")).toHaveAttribute("href", "https://github.com/a/b/pull/42");
    await userEvent.click(screen.getByRole("button", { name: "Otevřít složku" }));
    expect(open).toHaveBeenCalledWith({ params: { runId: "run-1" }, body: {} });
    await userEvent.click(screen.getByRole("button", { name: "Otevřít soubor out.md" }));
    expect(open).toHaveBeenLastCalledWith({
      params: { runId: "run-1" },
      body: { artifact: "out.md" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Otevřít soubor plan.md" }));
    expect(open).toHaveBeenLastCalledWith({
      params: { runId: "run-1" },
      body: { artifact: "plan.md" },
    });
  });

  it("opens the PR in the bridge sheet when onOpen is given", async () => {
    const onOpen = vi.fn();
    const url = "https://github.com/a/b/pull/42";
    render(<ApprovalSummary cells={[{ id: "pr", label: "#42", url }]} onOpen={onOpen} />);
    await userEvent.click(screen.getByRole("button", { name: "Otevřít PR" }));
    expect(onOpen).toHaveBeenCalledWith(selectionFor("pr", url));
  });

  it("links the issue out", () => {
    const url = "https://x.atlassian.net/browse/ABC-7";
    render(<ApprovalSummary cells={[{ id: "issue", label: "ABC-7", url }]} />);
    expect(item("issue").querySelector("a")).toHaveAttribute("href", url);
  });

  it("offers no open-folder button in remote mode", () => {
    remote.on = true;
    render(<ApprovalSummary cells={[{ id: "artifacts", runId: "run-1", folderPath: "/tmp/r" }]} />);
    expect(screen.queryByRole("button", { name: "Otevřít složku" })).toBeNull();
  });
});
