import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunView } from "./run";
import { useRunArtifacts } from "./useRunArtifacts";

const { remoteRef } = vi.hoisted(() => ({ remoteRef: { current: false } }));
vi.mock("../../state/desktopTarget", () => ({ isRemoteMode: () => remoteRef.current }));
vi.mock("../workflows", () => ({ useWorkflowsQuery: () => ({ data: [] }) }));
vi.mock("./mutations", () => ({ useOpenTaskRunFolderMutation: () => ({ mutate: vi.fn() }) }));

const run = {
  runId: "delivery_1",
  kind: "workflow",
  owner: "delivery",
  status: "done",
  outputArtifactName: "report.md",
  prOutput: { url: "https://github.com/a/b/pull/1", additions: 1, deletions: 0, files: [] },
} as unknown as RunView;

beforeEach(() => {
  remoteRef.current = false;
});

describe("useRunArtifacts", () => {
  it("lists the PR, the file and the folder locally", () => {
    const { result } = renderHook(() => useRunArtifacts(run));
    expect(result.current.map((a) => a.kind)).toEqual(["pr", "file", "folder"]);
  });

  it("keeps only the PR in remote mode (files live on the other computer)", () => {
    remoteRef.current = true;
    const { result } = renderHook(() => useRunArtifacts(run));
    expect(result.current.map((a) => a.kind)).toEqual(["pr"]);
  });
});
