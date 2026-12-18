import { renderWithProviders as render, screen } from "../../../test/render";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalSummary } from "./ApprovalSummary";

const { open, remote } = vi.hoisted(() => ({ open: vi.fn(), remote: { on: false } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../../runs/mutations", () => ({
  useOpenTaskRunFolderMutation: () => ({ mutate: open }),
}));
vi.mock("../../../state/desktopTarget", () => ({ isRemoteMode: () => remote.on }));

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
          },
        ]}
      />,
    );
    expect(item("pr").querySelector("a")).toHaveAttribute("href", "https://github.com/a/b/pull/42");
    await userEvent.click(screen.getByRole("button", { name: "Otevřít složku" }));
    expect(open).toHaveBeenCalledWith({ params: { runId: "run-1" }, body: {} });
    await userEvent.click(screen.getByRole("button", { name: "Otevřít soubor" }));
    expect(open).toHaveBeenLastCalledWith({
      params: { runId: "run-1" },
      body: { artifact: "out.md" },
    });
  });

  it("offers no open-folder button in remote mode", () => {
    remote.on = true;
    render(<ApprovalSummary cells={[{ id: "artifacts", runId: "run-1", folderPath: "/tmp/r" }]} />);
    expect(screen.queryByRole("button", { name: "Otevřít složku" })).toBeNull();
  });
});
