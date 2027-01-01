import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_LOOP_STATE } from "../loop";
import { useTaskSubmit } from "./useTaskSubmit";

/**
 * Task 9b: `useTaskSubmit` no longer accepts a `teamId` option — its sole caller,
 * `TaskCommandLine`, dropped the team-tag mirror it used to feed this hook with,
 * since a tagged team doesn't reach a run yet (see `docs/api/teams.md`). The
 * dispatched body must never grow a `teamId` key from this hook; that's the one
 * assertion worth keeping at this level (contract-level `teamId` coverage lives in
 * `libs/contracts/src/tasks/tasks.contract.test.ts`, which this task leaves alone).
 */

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

const createTask = vi.fn();
vi.mock("../mutations", () => ({
  useCreateTaskMutation: () => ({ mutate: createTask, isPending: false }),
}));

const createLoop = vi.fn();
vi.mock("../../loops", () => ({
  useCreateLoopMutation: () => ({ mutate: createLoop, isPending: false }),
}));

const processIssue = vi.fn();
vi.mock("../../inbox/mutations", () => ({
  useProcessInboxItemMutation: () => ({ mutate: processIssue, isPending: false }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

const BASE_ARGS = {
  title: "",
  composedText: "zkontroluj zálohy",
  paths: [],
  output: undefined,
  chosenTarget: null,
  isLoop: false,
  loop: INITIAL_LOOP_STATE,
  now: Date.now(),
  text: "zkontroluj zálohy",
  onClose: vi.fn(),
  setScheduledWhen: vi.fn(),
};

describe("useTaskSubmit", () => {
  beforeEach(() => {
    createTask.mockClear();
    createLoop.mockClear();
  });

  it("never puts a teamId key on the dispatched createTask body — Task 9b, the option is gone", () => {
    const { result } = renderHook(() => useTaskSubmit(BASE_ARGS));

    act(() => result.current.handleSubmit(null));

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(createTask.mock.calls[0]?.[0].body).not.toHaveProperty("teamId");
  });

  it("sends immediate on a single dispatch", () => {
    const { result } = renderHook(() => useTaskSubmit({ ...BASE_ARGS, immediate: true }));
    act(() => result.current.handleSubmit(null));
    expect(createTask.mock.calls[0]?.[0].body).toMatchObject({ immediate: true });
  });

  it("sends the prior workflow run as fromRunRef", () => {
    createTask.mockClear();
    const { result } = renderHook(() => useTaskSubmit({ ...BASE_ARGS, fromRunRef: "release_1" }));
    act(() => result.current.handleSubmit(null));
    expect(createTask.mock.calls[0]?.[0].body).toMatchObject({ fromRunRef: "release_1" });
  });

  it("carries todoId and immediate through the loop entry task", () => {
    const loop = {
      ...INITIAL_LOOP_STATE,
      objective: "migrate then document",
      maker: "agent:a",
      reviewer: "agent:r",
    };
    const { result } = renderHook(() =>
      useTaskSubmit({ ...BASE_ARGS, isLoop: true, loop, todoId: "todo-1", immediate: true }),
    );
    act(() => result.current.handleSubmit(null));
    expect(createLoop).toHaveBeenCalledTimes(1);
    createLoop.mock.calls[0]?.[1].onSuccess();
    expect(createTask.mock.calls[0]?.[0].body).toMatchObject({
      todoId: "todo-1",
      immediate: true,
      target: { kind: "loop" },
    });
  });

  it.each([
    [
      { outcome: "dispatched", runRef: "run a/1", task: { id: "t1" } },
      "/dashboard?run=run%20a%2F1",
    ],
    [{ outcome: "pending", task: { id: "t1" } }, "/dashboard?run=t1"],
  ])("lands on the bridge with the run sheet open (%#)", (body, href) => {
    push.mockClear();
    createTask.mockImplementation((_a, opts) =>
      opts.onSuccess({ status: 200, body, headers: new Headers() }),
    );
    const { result } = renderHook(() => useTaskSubmit(BASE_ARGS));
    act(() => result.current.handleSubmit(null));
    expect(push).toHaveBeenCalledWith(href);
  });

  it.each([
    [[{ taskId: "t 9", startedAt: "2026-01-01T00:00:00Z" }], "/dashboard?run=t%209"],
    [[], "/dashboard/inbox/issues/p1/i1"],
  ])("the issue flow lands on the bridge run sheet, else the issue page (%#)", (runs, href) => {
    push.mockClear();
    processIssue.mockImplementation((_a, opts) =>
      opts.onSuccess({ status: 200, body: { runs }, headers: new Headers() }),
    );
    const issue = { id: "i1", projectId: "p1", project: { id: "p1" }, runs: [] };
    const { result } = renderHook(() => useTaskSubmit({ ...BASE_ARGS, issue: issue as never }));
    act(() => result.current.handleSubmit(null));
    expect(push).toHaveBeenCalledWith(href);
  });
});
