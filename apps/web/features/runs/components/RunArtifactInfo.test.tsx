import { renderWithProviders as render, screen } from "../../../test/render";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { RunView } from "../run";
import { RunArtifactInfo, RunArtifactInfoTestId } from "./RunArtifactInfo";

const run = {
  runId: "delivery_42",
  kind: "workflow",
  owner: "delivery",
  status: "done",
  pct: null,
  title: "",
  prompt: "",
  project: "",
  startedAt: "2026-10-20T10:00:00Z",
  logBase: null,
  folderPath: "/data/runs/delivery_42",
} as RunView;

describe("RunArtifactInfo", () => {
  it("shows the folder path with an open button", async () => {
    const onOpenFolder = vi.fn();
    render(<RunArtifactInfo done onOpenFolder={onOpenFolder} run={run} />);
    expect(screen.getByTestId(RunArtifactInfoTestId.Path)).toHaveTextContent(
      "/data/runs/delivery_42",
    );
    await userEvent.click(screen.getByTestId(RunArtifactInfoTestId.Open));
    expect(onOpenFolder).toHaveBeenCalledOnce();
  });

  it("shows a delivered file's path", () => {
    render(
      <RunArtifactInfo
        done
        run={{
          ...run,
          outputArtifactName: "report.md",
          outputFilePath: "/data/runs/delivery_42/02_x/report.md",
        }}
      />,
    );
    expect(screen.getByTestId(RunArtifactInfoTestId.Path)).toHaveTextContent(
      "/data/runs/delivery_42/02_x/report.md",
    );
  });

  it("stays silent until the run is done", () => {
    render(<RunArtifactInfo done={false} run={run} />);
    expect(screen.queryByTestId(RunArtifactInfoTestId.Root)).not.toBeInTheDocument();
  });
});
