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
  private applying = false;

  constructor(
    private readonly store: SystemConfigStore,
    private readonly agents: AgentRunnerService,
    private readonly workflows: WorkflowRunnerService,
    private readonly chat: ChatSessionService,
    private readonly chatEvents: ChatEventsService,
  ) {}

  onApplicationBootstrap(): Promise<void> {
    this.subscribe();
    return this.recheck();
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
      setImmediate(() => void this.recheck());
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
    return (
      this.agents.listRunning().filter((r) => r.status === "running").length +
      this.workflows.list().filter((r) => r.status === "running").length +
      this.chat.activeTurnCount()
    );
  }

  status(): AiEngineSwitchStatus {
    const cfg = this.store.current();
    return {
      engine: cfg.aiEngine,
      pending: cfg.pendingAiEngine ?? null,
      activeRuns: this.activeRuns(),
    };
  }

  async request(engine: AiEngine): Promise<AiEngineSwitchStatus> {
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
  }

  async recheck(): Promise<void> {
    if (this.applying) return;
    const cur = this.store.current();
    if (cur.pendingAiEngine === undefined) return;
    if (this.activeRuns() > 0) return this.emit();
    this.applying = true;
    try {
      // Re-read at write time: another section may have saved while we awaited.
      await this.write({
        ...this.store.current(),
        aiEngine: cur.pendingAiEngine,
        pendingAiEngine: undefined,
      });
      this.logger.log(`Pending AI engine switch applied: ${cur.pendingAiEngine}`);
    } finally {
      this.applying = false;
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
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
