import type { AgentRun, WorkflowRun } from "@zibby/contracts";
import { Subject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import type { AgentRunnerService } from "../agents/agent-runner.service";
import type { ChatEventsService, ChatTurnEvent } from "../chat/chat-events.service";
import type { ChatSessionService } from "../chat/chat-session.service";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import type { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { AiEngineSwitchService } from "./ai-engine-switch.service";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(config: Parameters<typeof fakeSystemConfigStore>[0] = {}) {
  const store = fakeSystemConfigStore(config);
  const agentRuns: Array<{ status: string }> = [];
  const workflowRuns: Array<{ status: string }> = [];
  const agentListeners: Array<(run: AgentRun) => void> = [];
  const workflowListeners: Array<(run: WorkflowRun) => void> = [];
  const turnListeners: Array<() => void> = [];
  const chat = { count: 0 };
  const events = new Subject<ChatTurnEvent>();
  const service = new AiEngineSwitchService(
    store,
    {
      countRunning: () => agentRuns.filter((r) => r.status === "running").length,
      onRunStatus: (l: (run: AgentRun) => void) => {
        agentListeners.push(l);
        return () => undefined;
      },
    } as unknown as AgentRunnerService,
    {
      countRunning: () => workflowRuns.filter((r) => r.status === "running").length,
      onRunStatus: (l: (run: WorkflowRun) => void) => {
        workflowListeners.push(l);
        return () => undefined;
      },
    } as unknown as WorkflowRunnerService,
    {
      activeTurnCount: () => chat.count,
      onTurnSettled: (l: () => void) => {
        turnListeners.push(l);
        return () => undefined;
      },
    } as unknown as ChatSessionService,
    { stream: () => events.asObservable() } as unknown as ChatEventsService,
  );
  service.subscribe();
  return { store, service, agentRuns, agentListeners, chat, events, turnListeners };
}

describe("AiEngineSwitchService", () => {
  it("applies immediately when nothing runs", async () => {
    const { store, service } = setup();
    expect(await service.request("opencode")).toEqual({
      engine: "opencode",
      pending: null,
      activeRuns: 0,
    });
    expect(store.current().aiEngine).toBe("opencode");
    expect(store.current().pendingAiEngine).toBeUndefined();
  });

  it("queues while an agent runs, then applies when it ends", async () => {
    const { store, service, agentRuns, agentListeners } = setup();
    agentRuns.push({ status: "running" });
    const status = await service.request("opencode");
    expect(status).toEqual({ engine: "claude", pending: "opencode", activeRuns: 1 });
    expect(store.current().aiEngine).toBe("claude");
    expect(store.current().pendingAiEngine).toBe("opencode");
    agentRuns[0] = { status: "done" };
    for (const l of agentListeners) l({} as AgentRun);
    await flush();
    expect(store.current().aiEngine).toBe("opencode");
    expect(store.current().pendingAiEngine).toBeUndefined();
  });

  it("does not count paused-limit / parked / awaiting-approval runs", async () => {
    const { store, service, agentRuns } = setup();
    agentRuns.push(
      { status: "paused-limit" },
      { status: "parked" },
      { status: "awaiting-approval" },
    );
    await service.request("opencode");
    expect(store.current().aiEngine).toBe("opencode");
  });

  it("requesting the current engine cancels a pending switch", async () => {
    const { store, service, agentRuns } = setup();
    agentRuns.push({ status: "running" });
    await service.request("opencode");
    expect(await service.request("claude")).toEqual({
      engine: "claude",
      pending: null,
      activeRuns: 1,
    });
    expect(store.current().pendingAiEngine).toBeUndefined();
  });

  it("requesting the current engine with nothing pending writes nothing", async () => {
    const { store, service } = setup();
    const write = vi.spyOn(store, "write");
    await service.request("claude");
    expect(write).not.toHaveBeenCalled();
  });

  it("a chat turn ending via the error path triggers the re-check", async () => {
    const { store, service, chat, events } = setup();
    chat.count = 1;
    await service.request("opencode");
    expect(store.current().pendingAiEngine).toBe("opencode");
    chat.count = 0;
    events.next({ conversationId: "c", turnId: "t", type: "error", message: "x" });
    await flush();
    expect(store.current().aiEngine).toBe("opencode");
  });

  it("a settled reservation triggers the re-check", async () => {
    const { store, service, chat, turnListeners } = setup();
    chat.count = 1;
    await service.request("opencode");
    chat.count = 0;
    for (const l of turnListeners) l();
    await flush();
    expect(store.current().aiEngine).toBe("opencode");
  });

  it("a cancel and an apply racing never overwrite each other", async () => {
    const { store, service, agentRuns } = setup();
    agentRuns.push({ status: "running" });
    await service.request("opencode");
    agentRuns[0] = { status: "done" };
    await Promise.all([service.recheck(), service.request("claude")]);
    expect(store.current().aiEngine).toBe("claude");
    expect(store.current().pendingAiEngine).toBeUndefined();
  });

  it("applies a persisted pending switch at boot", async () => {
    const { store, service } = setup({ pendingAiEngine: "opencode" });
    await service.onApplicationBootstrap();
    expect(store.current().aiEngine).toBe("opencode");
    expect(store.current().pendingAiEngine).toBeUndefined();
  });

  it("a failing write at boot resolves instead of rejecting", async () => {
    const { store, service } = setup({ pendingAiEngine: "opencode" });
    vi.spyOn(store, "write").mockRejectedValue(new Error("disk full"));
    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it("notifies onChange after an apply", async () => {
    const { service } = setup();
    const listener = vi.fn();
    service.onChange(listener);
    await service.request("opencode");
    expect(listener).toHaveBeenCalled();
  });
});
