import { Injectable } from "@nestjs/common";

/** What the server knows about a director run: which goal instance its tools act on. */
export interface GoalDirectorRunContext {
  goalId: string;
  /** projectId, or "_" for a goal without a project. */
  instanceKey: string;
  /** The project reference the run was launched for ("" = none). */
  project: string;
  /** The director turn number this run is. */
  turn: number;
  startedAt: string;
}

/** A bare numeric pid, the only suffix that may follow a header id in a core run id. */
const isPid = (text: string): boolean => /^\d+$/.test(text);
/** A header id ends in its start time (`<agentId>_<startedMs>`); a bare agent id is no run id. */
const hasStartedMs = (id: string): boolean => /_\d+$/.test(id);

/**
 * Which runs are director runs (in-memory, fail closed). `GoalDirectorService` registers the id
 * the run's MCP header will carry — `${agentId}_${startedMs}` (`AgentRunnerService.startDirector`'s
 * `onRunId`) — before the process spawns and unregisters it when the turn ends. A lookup uses
 * the same matching rules as `findAnswer` in `run-mcp.controller.ts`: exact, `${key}.<stage>`, or
 * the header id vs the core id `${agentId}_${startedMs}_${pid}` (only a bare numeric pid may
 * follow), so no other run's id can resolve. Anything else, and an empty id, resolves to `null`.
 */
@Injectable()
export class GoalDirectorRunRegistry {
  private readonly runs = new Map<string, GoalDirectorRunContext>();

  register(runId: string, context: GoalDirectorRunContext): void {
    const key = runId.trim();
    if (key) this.runs.set(key, context);
  }

  unregister(runId: string): void {
    this.runs.delete(runId.trim());
  }

  /** Drop every run of one goal (goal deleted / turn state reset). */
  unregisterGoal(goalId: string): void {
    for (const [key, ctx] of this.runs) if (ctx.goalId === goalId) this.runs.delete(key);
  }

  lookup(runId: string | undefined): GoalDirectorRunContext | null {
    const id = runId?.trim();
    if (!id) return null;
    const exact = this.runs.get(id);
    if (exact) return exact;
    for (const [key, ctx] of this.runs) {
      if (
        id.startsWith(`${key}.`) ||
        (hasStartedMs(id) && key.startsWith(`${id}_`) && isPid(key.slice(id.length + 1))) ||
        (hasStartedMs(key) && id.startsWith(`${key}_`) && isPid(id.slice(key.length + 1)))
      ) {
        return ctx;
      }
    }
    return null;
  }

  get size(): number {
    return this.runs.size;
  }
}
