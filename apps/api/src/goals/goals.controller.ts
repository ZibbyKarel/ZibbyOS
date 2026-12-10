import { Controller } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import {
  CreateGoalSchema,
  type Goal,
  GoalCriterionVerdictInputSchema,
  GoalDirectorNoteInputSchema,
  type GoalStateView,
  MERGE_GRANT_MAX_HOURS,
  SetMergeGrantSchema,
  UpdateGoalSchema,
  goalExpired,
  goalsContract,
  rollupGoal,
} from "@zibby/contracts";
import { hasOperatorToken, requireOperatorTokenIf } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { makeErrorMapper } from "../shared/http/error-mapping";
import { GoalDirectorStore } from "./goal-director.store";
import { goalPatchWidens } from "./goal-widening";
import { GOAL_DIRECTOR_ENGINE, type GoalDirectorEnginePort } from "./goal-director.port";
import { GoalStateStore } from "./goal-state.store";
import {
  GoalConflictError,
  GoalInstanceNotFoundError,
  GoalInstanceNotParkedError,
  GoalNotFoundError,
  InvalidGoalError,
  InvalidGoalIdError,
} from "./goals.errors";
import { GoalsStorageService } from "./goals.storage.service";

const errors = makeErrorMapper("Goal", {
  missing: [GoalNotFoundError, InvalidGoalIdError, GoalInstanceNotFoundError],
  conflict: [GoalConflictError],
});

const invalid = (error: unknown) =>
  error instanceof InvalidGoalError
    ? ({ status: 422, body: { message: error.message } } as const)
    : undefined;

/** Strict parse failure (unknown key such as `mergeGrant`, or a bad combination). */
const unprocessable = (message = "invalid goal") => ({ status: 422, body: { message } }) as const;

const notParked = (error: unknown) =>
  error instanceof GoalInstanceNotParkedError
    ? ({ status: 409, body: { message: error.message } } as const)
    : undefined;

/** Operator notes waiting for the next director turn (the oldest drop first). */
const MAX_PENDING_NOTES = 20;

const NO_TOKEN = {
  status: 401,
  body: { message: "Setting or revoking a merge grant requires the operator token." },
} as const;

/**
 * Implements `goalsContract`: definitions via the storage service, state via the state store.
 * The merge grant is written only by `setGoalMergeGrant` / `clearGoalMergeGrant`, both behind
 * the operator token (the same check as the Autopilot raise/resume). Creating an enabled goal
 * and a widening PATCH ({@link goalPatchWidens}) need it too; narrowing stays open.
 */
@Controller()
export class GoalsController {
  constructor(
    private readonly storage: GoalsStorageService,
    private readonly states: GoalStateStore,
    private readonly tokens: OperatorTokenService,
    private readonly projects: ProjectsStorageService,
    private readonly directors: GoalDirectorStore,
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * The engine lives in `GoalEngineModule`, which imports this module: resolved lazily by its
   * class token (same pattern as the `zibby-run` MCP controller), `null` when it is not booted.
   */
  private engine(): GoalDirectorEnginePort | null {
    try {
      return this.moduleRef.get<GoalDirectorEnginePort>(GOAL_DIRECTOR_ENGINE, { strict: false });
    } catch {
      return null;
    }
  }

  /** The goal and the named instance must exist (else 404 through the error mapper). */
  private async requireInstance(id: string, instance: string): Promise<Goal> {
    const goal = await this.storage.get(id);
    const state = await this.states.read(goal.id, goal.createdAt);
    if (!Object.hasOwn(state.instances, instance)) {
      throw new GoalInstanceNotFoundError(id, instance);
    }
    return goal;
  }

  /** Why a grant cannot be set on `goal`, or null (ceiling tier3, until ≤ 24 h, projects in scope). */
  private async grantIssue(
    goal: Goal,
    projectIds: string[],
    until: string,
  ): Promise<string | null> {
    if (goal.ceiling !== "tier3") return "a merge grant needs the goal's ceiling tier3";
    const end = Date.parse(until);
    const now = Date.now();
    if (!(end > now)) return "until must be in the future";
    if (end > now + MERGE_GRANT_MAX_HOURS * 3_600_000) {
      return `until must be at most ${MERGE_GRANT_MAX_HOURS} h ahead`;
    }
    const scope = goal.scope;
    let allowed: Set<string>;
    if (scope.kind === "none") return "the goal is not tied to a project";
    else if (scope.kind === "projects") allowed = new Set(scope.projectIds);
    else {
      const all = await this.projects.list();
      allowed = new Set(
        all.filter((p) => scope.kind === "all" || p.companyId === scope.companyId).map((p) => p.id),
      );
    }
    const outside = projectIds.filter((id) => !allowed.has(id));
    return outside.length ? `outside the goal's scope: ${outside.join(", ")}` : null;
  }

  private async view(goal: Goal, state?: Awaited<ReturnType<GoalStateStore["read"]>>) {
    const s = state ?? (await this.states.read(goal.id, goal.createdAt));
    return { state: s, rollup: rollupGoal(goal, s) } satisfies GoalStateView;
  }

  @TsRestHandler(goalsContract)
  handler() {
    return tsRestHandler(goalsContract, {
      createGoal: async ({ body, headers }) => {
        const parsed = CreateGoalSchema.safeParse(body);
        if (!parsed.success) return unprocessable(parsed.error.issues[0]?.message);
        // A mandate born expired would never act: refused, not stored.
        if (goalExpired(parsed.data)) return unprocessable("expiresAt must be in the future");
        // A disabled goal starts nothing; enabling it later is a widening PATCH.
        requireOperatorTokenIf(
          parsed.data.enabled,
          this.tokens,
          headers,
          "Creating an enabled goal",
        );
        return errors.created(() => this.storage.create(parsed.data), invalid);
      },

      listGoals: async () => {
        const goals = await this.storage.list();
        const body = await Promise.all(
          goals.map(async (goal) => ({ ...goal, rollup: (await this.view(goal)).rollup })),
        );
        return { status: 200, body } as const;
      },

      getGoal: ({ params: { id } }) => errors.or404(id, () => this.storage.get(id)),

      updateGoal: async ({ params: { id }, body, headers }) => {
        const parsed = UpdateGoalSchema.safeParse(body);
        if (!parsed.success) return unprocessable(parsed.error.issues[0]?.message);
        return errors.or404(
          id,
          async () => {
            const widened = goalPatchWidens(await this.storage.get(id), parsed.data);
            requireOperatorTokenIf(
              widened.length > 0,
              this.tokens,
              headers,
              `Widening a goal (${widened.join(", ")})`,
            );
            return this.storage.update(id, parsed.data);
          },
          invalid,
        );
      },

      deleteGoal: ({ params: { id } }) =>
        errors.or404(id, async () => {
          await this.storage.delete(id);
          await this.states.remove(id);
          await this.directors.removeGoal(id);
          return { id };
        }),

      getGoalState: ({ params: { id } }) =>
        errors.or404(id, async () => this.view(await this.storage.get(id))),

      getGoalTimeline: ({ params: { id }, query }) =>
        errors.or404(id, async () => {
          await this.storage.get(id);
          return this.states.timeline(id, query);
        }),

      wakeGoal: ({ params: { id } }) =>
        errors.or404(id, async () => {
          const goal = await this.storage.get(id);
          return this.view(goal, await this.states.wake(id, goal.createdAt));
        }),

      setGoalMergeGrant: async ({ params: { id }, body, headers }) => {
        if (!hasOperatorToken(this.tokens, headers)) return NO_TOKEN;
        const parsed = SetMergeGrantSchema.safeParse(body);
        if (!parsed.success) return unprocessable(parsed.error.issues[0]?.message);
        const { projectIds, until } = parsed.data;
        return errors.or404(
          id,
          async () => {
            const issue = await this.grantIssue(await this.storage.get(id), projectIds, until);
            if (issue) throw new InvalidGoalError(issue);
            return this.storage.setMergeGrant(id, {
              projectIds: [...new Set(projectIds)],
              until: new Date(Date.parse(until)).toISOString(),
              grantedAt: new Date().toISOString(),
            });
          },
          invalid,
        );
      },

      clearGoalMergeGrant: async ({ params: { id }, headers }) => {
        if (!hasOperatorToken(this.tokens, headers)) return NO_TOKEN;
        return errors.or404(id, () => this.storage.setMergeGrant(id, undefined));
      },

      getGoalDirector: ({ params: { id, instance } }) =>
        errors.or404(id, async () => {
          await this.requireInstance(id, instance);
          return this.directors.view(id, instance);
        }),

      addGoalDirectorNote: async ({ params: { id, instance }, body }) => {
        try {
          const goal = await this.requireInstance(id, instance);
          const parsed = GoalDirectorNoteInputSchema.safeParse(body);
          if (!parsed.success) return unprocessable(parsed.error.issues[0]?.message);
          const { text } = parsed.data;
          const session = await this.directors.updateSession(id, instance, (s) => {
            s.pendingOperatorNotes = [...s.pendingOperatorNotes, text].slice(-MAX_PENDING_NOTES);
          });
          await this.directors.appendJournal(id, instance, {
            ts: new Date().toISOString(),
            turn: session.turn,
            kind: "operator",
            text,
          });
          // Like the wake route, for this one instance: the next tick runs a director turn.
          await this.states.wakeInstance(id, instance, goal.createdAt);
          return { status: 202, body: { ok: true } } as const;
        } catch (error) {
          if (errors.isMissing(error)) {
            return errors.notFound(id);
          }
          throw error;
        }
      },

      setGoalCriterionVerdict: async ({ params: { id, instance, criterionId }, body }) => {
        try {
          const goal = await this.requireInstance(id, instance);
          const parsed = GoalCriterionVerdictInputSchema.safeParse(body);
          if (!parsed.success) return unprocessable(parsed.error.issues[0]?.message);
          const criteria = await this.directors.readCriteria(id, instance);
          const criterion = criteria.find((c) => c.id === criterionId);
          if (!criterion) return errors.notFound(`${id}/${instance}/${criterionId}`);
          if (criterion.verify.kind !== "operator") {
            return unprocessable("only operator criteria can be decided by the operator");
          }
          const { passes, evidence } = parsed.data;
          const after = await this.directors.recordVerdicts(
            id,
            instance,
            [{ id: criterionId, passes, ...(evidence ? { evidence } : {}) }],
            new Date().toISOString(),
          );
          const session = await this.directors.readSession(id, instance);
          const allPass = after.length > 0 && after.every((c) => c.passes);
          await this.directors.appendJournal(id, instance, {
            ts: new Date().toISOString(),
            turn: session.turn,
            kind: "verify",
            text: `operator: ${criterionId} ${passes ? "passes" : "fails"}${evidence ? ` — ${evidence}` : ""}`,
            ok: passes,
          });
          const engine = this.engine();
          const summary = `All ${after.length} criteria verified.`;
          const done = allPass ? await engine?.markDirectorDone(id, instance, summary) : false;
          if (done) {
            await this.directors.appendJournal(id, instance, {
              ts: new Date().toISOString(),
              turn: session.turn,
              kind: "verify",
              text: `${summary} Goal instance done.`,
              ok: true,
            });
          } else if (engine) {
            await engine.wakeDirector(id, instance);
          } else {
            await this.states.wakeInstance(id, instance, goal.createdAt);
          }
          return { status: 200, body: await this.directors.view(id, instance) } as const;
        } catch (error) {
          if (errors.isMissing(error)) return errors.notFound(id);
          throw error;
        }
      },

      resumeGoalInstance: ({ params: { id, instance } }) =>
        errors.or404(
          id,
          async () => {
            const goal = await this.storage.get(id);
            return this.view(goal, await this.states.resume(id, instance, goal.createdAt));
          },
          notParked,
        ),
    });
  }
}
