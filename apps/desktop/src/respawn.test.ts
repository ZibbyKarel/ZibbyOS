import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextRespawn, startSupervised, superviseChild } from "./respawn";

class FakeChild extends EventEmitter {
  pid: number | undefined = 1;
  exitCode: number | null = null;
  signalCode: string | null = null;
  crash() {
    this.exitCode = 1;
    this.emit("exit", 1, null);
  }
}
const asChild = (child: FakeChild) => child as unknown as ChildProcess;

describe("nextRespawn", () => {
  it("waits 1, 5, 15 and 60 s and then gives up", () => {
    expect([0, 1, 2, 3, 4].map((n) => nextRespawn(n, 0).delayMs)).toEqual([
      1_000,
      5_000,
      15_000,
      60_000,
      null,
    ]);
  });

  it("starts again at 1 s after 10 stable minutes", () => {
    expect(nextRespawn(4, 10 * 60_000)).toEqual({ delayMs: 1_000, crashes: 1 });
    expect(nextRespawn(4, 10 * 60_000 - 1).delayMs).toBeNull();
  });
});

describe("superviseChild", () => {
  let children: FakeChild[];
  let quitting: boolean;
  const spawn = vi.fn(() => {
    // Never two API processes: whatever was spawned before has ended.
    for (const c of children) expect(c.exitCode !== null || c.pid === undefined).toBe(true);
    const child = new FakeChild();
    children.push(child);
    return asChild(child);
  });
  const onGiveUp = vi.fn<(retry: () => void) => void>();
  const last = () => children[children.length - 1]!;
  const supervise = () =>
    superviseChild(asChild(last()), { spawn, isQuitting: () => quitting, onGiveUp });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    children = [new FakeChild()];
    quitting = false;
  });
  afterEach(() => vi.useRealTimers());

  it("spawns a new child 1 s after an exit and watches it too", () => {
    supervise();
    last().crash();
    vi.advanceTimersByTime(999);
    expect(spawn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(spawn).toHaveBeenCalledTimes(1);
    last().crash();
    vi.advanceTimersByTime(5_000);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it("starts no timer when the app is quitting at the exit", () => {
    supervise();
    quitting = true;
    last().crash();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not spawn when the app starts quitting during the wait", () => {
    supervise();
    last().crash();
    quitting = true;
    vi.runAllTimers();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("counts the error and the exit of one child once", () => {
    supervise();
    last().pid = undefined;
    last().emit("error", new Error("spawn failed"));
    last().crash();
    vi.runAllTimers();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("ignores an error of a child that is still running", () => {
    supervise();
    last().emit("error", new Error("kill failed"));
    last().emit("error", new Error("again"));
    vi.runAllTimers();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("handles a child that is already dead", () => {
    last().exitCode = 1;
    supervise();
    vi.advanceTimersByTime(1_000);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("gives up on the fifth quick crash until retried", () => {
    supervise();
    for (let i = 0; i < 5; i++) {
      last().crash();
      vi.runAllTimers();
    }
    expect(spawn).toHaveBeenCalledTimes(4);
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    onGiveUp.mock.calls[0]![0]();
    expect(spawn).toHaveBeenCalledTimes(5);
    last().crash();
    vi.advanceTimersByTime(1_000);
    expect(spawn).toHaveBeenCalledTimes(6);
  });

  it("ignores a retry that comes while the app is quitting", () => {
    supervise();
    for (let i = 0; i < 5; i++) {
      last().crash();
      vi.runAllTimers();
    }
    quitting = true;
    onGiveUp.mock.calls[0]![0]();
    expect(spawn).toHaveBeenCalledTimes(4);
  });

  it("restarts a child that crashes before the first healthy check", async () => {
    let healthy!: (ok: boolean) => void;
    children = [];
    const ready = startSupervised({
      spawn,
      isQuitting: () => quitting,
      onGiveUp,
      waitHealthy: () => new Promise((resolve) => (healthy = resolve)),
    });
    expect(children).toHaveLength(1);
    last().crash();
    vi.advanceTimersByTime(1_000);
    expect(children).toHaveLength(2);
    healthy(true);
    await expect(ready).resolves.toBe(true);
  });

  it("passes a failed startup wait through", async () => {
    children = [];
    await expect(
      startSupervised({
        spawn,
        isQuitting: () => quitting,
        onGiveUp,
        waitHealthy: async () => false,
      }),
    ).resolves.toBe(false);
  });
});
