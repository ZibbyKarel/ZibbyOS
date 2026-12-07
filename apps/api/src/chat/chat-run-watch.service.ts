import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { LoopRunnerService } from "../loops/loop-runner.service";
import { isPrimaryInstance } from "../shared/instance-role";
import { TERMINAL_AGENT, TERMINAL_LOOP, TERMINAL_WORKFLOW } from "../tasks/task-scheduler.service";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { ChatRunWatchStore } from "./chat-run-watch.store";
import { ChatSessionService } from "./chat-session.service";

export const MAX_WATCHES_PER_CONVERSATION = 5;
export const MAX_WATCH_CHAIN = 3;
export const MAX_THEN_LENGTH = 2000;

export interface WatchInput {
  conversationId: string;
  runRef: string;
  then: string;
  chain: number;
}
export type WatchResult = { ok: true; firedNow: boolean } | { ok: false; error: string };

/**
 * todo-4 — lets the chat wait for a run: a durable watch resumes the conversation (a
 * gated `remote` turn, `origin: "run-watch"`) when the run reaches a terminal status.
 * Only the primary instance subscribes and fires; a send into a busy conversation is
 * queued by `ChatSessionService.sendMessage`.
 */
@Injectable()
export class ChatRunWatchService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ChatRunWatchService.name);
  private unsubscribes: Array<() => void> = [];

  constructor(
    private readonly store: ChatRunWatchStore,
    private readonly chat: ChatSessionService,
    private readonly agents: AgentRunnerService,
    private readonly workflows: WorkflowRunnerService,
    private readonly loops: LoopRunnerService,
  ) {}

  onModuleInit(): void {
    if (!isPrimaryInstance()) return;
    this.unsubscribes = [
      this.agents.onRunStatus((r) => this.onStatus(r.runId, r.status, TERMINAL_AGENT)),
      this.workflows.onRunStatus((r) =>
        this.onStatus(r.workflowRunId, r.status, TERMINAL_WORKFLOW),
      ),
      this.loops.onRunStatus((r) => this.onStatus(r.loopRunId, r.status, TERMINAL_LOOP)),
    ];
  }

  /**
   * Boot sweep: a run that ended while the API was down never emitted to us. Runs after every
   * onModuleInit, so ChatSessionService has re-attached detached turns before we send.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (!isPrimaryInstance()) return;
    for (const w of await this.store.pending()) {
      const run = this.lookup(w.runRef);
      if (!run)
        await this.store.take(w.runRef); // the run is gone — the watch can never fire
      else if (run.terminal) void this.fire(w.runRef, run.status);
    }
  }

  onModuleDestroy(): void {
    for (const off of this.unsubscribes) off();
    this.unsubscribes = [];
  }

  async watch(input: WatchInput): Promise<WatchResult> {
    // Only the primary subscribes and sweeps; a watch stored here would be lost.
    if (!isPrimaryInstance()) {
      return { ok: false, error: "Čekání na běh jde nastavit jen na hlavní instanci ZibbyOS." };
    }
    if (input.chain >= MAX_WATCH_CHAIN) {
      return { ok: false, error: "Příliš dlouhý řetěz čekání na běhy — počkej na operátora." };
    }
    if (input.then.length > MAX_THEN_LENGTH) {
      return { ok: false, error: `Text „then“ má max ${MAX_THEN_LENGTH} znaků.` };
    }
    if (!input.conversationId) return { ok: false, error: "Chybí konverzace pro čekání na běh." };
    const run = this.lookup(input.runRef);
    if (!run) return { ok: false, error: `Běh ${input.runRef} neexistuje.` };
    if (run.terminal) {
      await this.send(input.conversationId, input.runRef, run.status, input.then, input.chain);
      return { ok: true, firedNow: true };
    }
    if ((await this.store.countFor(input.conversationId)) >= MAX_WATCHES_PER_CONVERSATION) {
      return {
        ok: false,
        error: `V konverzaci už čeká ${MAX_WATCHES_PER_CONVERSATION} běhů — víc nelze.`,
      };
    }
    await this.store.add(input);
    // The run may have ended between the lookup and the add; nothing would emit again.
    const again = this.lookup(input.runRef);
    if (again?.terminal) void this.fire(input.runRef, again.status);
    return { ok: true, firedNow: false };
  }

  /** agent → workflow → loop; the first runner that knows the id wins. */
  private lookup(runRef: string): { status: string; terminal: boolean } | null {
    const tries: Array<() => { status: string; terminal: boolean }> = [
      () => {
        const r = this.agents.get(runRef);
        return { status: r.status, terminal: TERMINAL_AGENT.has(r.status) };
      },
      () => {
        const r = this.workflows.get(runRef);
        return { status: r.status, terminal: TERMINAL_WORKFLOW.has(r.status) };
      },
      () => {
        const r = this.loops.get(runRef);
        return { status: r.status, terminal: TERMINAL_LOOP.has(r.status) };
      },
    ];
    for (const t of tries) {
      try {
        return t();
      } catch {
        // not this runner's run
      }
    }
    return null;
  }

  private onStatus(runRef: string, status: string, terminal: ReadonlySet<string>): void {
    if (terminal.has(status)) void this.fire(runRef, status);
  }

  private async fire(runRef: string, status: string): Promise<void> {
    try {
      for (const w of await this.store.take(runRef)) {
        await this.send(w.conversationId, runRef, status, w.then, w.chain);
      }
    } catch (error) {
      this.logger.error(`run-watch ${runRef} failed: ${String(error)}`);
    }
  }

  private async send(
    conversationId: string,
    runRef: string,
    status: string,
    then: string,
    chain: number,
  ): Promise<void> {
    try {
      await this.chat.sendMessage(
        { conversationId, text: `Běh ${runRef} doběhl se stavem ${status}. Pokračuj: ${then}` },
        new Date(),
        "remote",
        { origin: "run-watch", chain },
      );
    } catch (error) {
      this.logger.error(`run-watch continuation of ${conversationId} failed: ${String(error)}`);
    }
  }
}
