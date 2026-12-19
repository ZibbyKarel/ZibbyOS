import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import type { AiEngine, AiEngineSwitchStatus } from "@zibby/contracts";
import { filter } from "rxjs";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { ChatEventsService } from "../chat/chat-events.service";
import { ChatSessionService } from "../chat/chat-session.service";
import { SystemConfigStore } from "../system/system-config.store";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";

/**
 * Switches the AI engine at runtime. A request applies at once when nothing is `running`
 * (agent run, workflow run, chat turn); otherwise it is persisted as
 * `SystemConfig.pendingAiEngine` and applied by {@link recheck} once the last one ends.
 * New runs meanwhile start on the current engine.
 */
@Injectable()
export class AiEngineSwitchService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AiEngineSwitchService.name);
  private readonly listeners = new Set<() => void>();
  private unsubscribes: Array<() => void> = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: SystemConfigStore,
    private readonly agents: AgentRunnerService,
    private readonly workflows: WorkflowRunnerService,
    private readonly chat: ChatSessionService,
    private readonly chatEvents: ChatEventsService,
  ) {}

  onApplicationBootstrap(): Promise<void> {
    this.subscribe();
    // A failed write must not reject app boot.
    return this.recheck().catch((error: unknown) =>
      this.logger.error(`AI engine switch boot re-check failed: ${String(error)}`),
    );
  }

  onModuleDestroy(): void {
    for (const off of this.unsubscribes) off();
    this.unsubscribes = [];
  }

  /** Hook every "something may have ended" signal to a deferred re-check. Idempotent. */
  subscribe(): void {
    if (this.unsubscribes.length > 0) return;
    // Deferred: chat emits `done`/`error` before it drops its `durable` entry.
    const later = () => {
      setImmediate(() => {
        this.recheck().catch((error: unknown) =>
          this.logger.error(`AI engine switch re-check failed: ${String(error)}`),
        );
      });
    };
    const sub = this.chatEvents
      .stream()
      .pipe(filter((e) => e.type === "done" || e.type === "error"))
      .subscribe(later);
    this.unsubscribes = [
      this.agents.onRunStatus(later),
      this.workflows.onRunStatus(later),
      this.chat.onTurnSettled(later),
      () => sub.unsubscribe(),
    ];
  }

  activeRuns(): number {
    return this.agents.countRunning() + this.workflows.countRunning() + this.chat.activeTurnCount();
  }

  status(): AiEngineSwitchStatus {
    const cfg = this.store.current();
    return {
      engine: cfg.aiEngine,
      pending: cfg.pendingAiEngine ?? null,
      activeRuns: this.activeRuns(),
    };
  }

  request(engine: AiEngine): Promise<AiEngineSwitchStatus> {
    return this.serialized(async () => {
      const cur = this.store.current();
      if (engine === cur.aiEngine) {
        if (cur.pendingAiEngine !== undefined)
          await this.write({ ...cur, pendingAiEngine: undefined });
      } else if (this.activeRuns() === 0) {
        await this.write({ ...cur, aiEngine: engine, pendingAiEngine: undefined });
        this.logger.log(`AI engine switched to ${engine}`);
      } else {
        await this.write({ ...cur, pendingAiEngine: engine });
      }
      return this.status();
    });
  }

  recheck(): Promise<void> {
    return this.serialized(async () => {
      // Config is read inside the chain; putConfig re-reads the engine fields just before its own write, narrowing (not closing) the overlap window.
      const cur = this.store.current();
      if (cur.pendingAiEngine === undefined) return;
      if (this.activeRuns() > 0) return this.emit();
      await this.write({ ...cur, aiEngine: cur.pendingAiEngine, pendingAiEngine: undefined });
      this.logger.log(`Pending AI engine switch applied: ${cur.pendingAiEngine}`);
    });
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** One writer at a time: a cancel and an apply can never overwrite each other. */
  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(fn, fn);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async write(next: Parameters<SystemConfigStore["write"]>[0]): Promise<void> {
    const { pendingAiEngine, ...rest } = next;
    await this.store.write(pendingAiEngine === undefined ? rest : next);
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
