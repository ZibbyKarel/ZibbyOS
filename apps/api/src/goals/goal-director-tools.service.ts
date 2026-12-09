import { Injectable } from "@nestjs/common";
import {
  type GoalAction,
  GoalActionSchema,
  type GoalActionType,
  type GoalCriterion,
  GoalCriterionVerifySchema,
  type GoalJournalEntry,
  type GoalJournalKind,
} from "@zibby/contracts";
import { WAKE_FLOOR_MS } from "./goal-action-executor";
import { GoalCatalogService } from "./goal-catalog.service";
import { GoalCriteriaError, GoalDirectorStore } from "./goal-director.store";
import {
  type DirectorCriterionInput,
  type DirectorFinishTurnInput,
  type DirectorRunRef,
  type DirectorToolResult,
  type DirectorToolsPort,
} from "../runner/run-mcp-director.port";
import { GoalDirectorRunRegistry } from "./goal-director-run.registry";
import { GoalEngineService } from "./goal-engine.service";
import { GoalFactsService, taskFactsOf } from "./goal-facts";
import { GoalVerifierService } from "./goal-verifier.service";
import { z } from "zod";

/** Actions a director may never take through `goal_act`: the verifier / operator own them. */
const REFUSED_ACTIONS: ReadonlySet<GoalActionType> = new Set(["done", "merge", "propose"]);

/** Journal entries put into the verifier's evidence and into `goal_get`. */
const EVIDENCE_JOURNAL = 30;
/** A verification run that takes longer is reported as pending (no verdict is stored). */
export const VERIFY_TIMEOUT_MS = 8 * 60 * 1000;
const RUN_SUMMARY_MAX = 2000;

const ok = (text: string): DirectorToolResult => ({ text });
const fail = (text: string): DirectorToolResult => ({ text, isError: true });
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The handlers behind the director's `zibby-run` MCP tools (`goal_get`, `catalog_list`,
 * `criteria_define`, `ledger_write`, `journal_append`, `goal_act`, `get_run`,
 * `request_verification`, `finish_turn`). Every handler works on the instance the run registry
 * resolved from the run id header and nothing else. The director gets NO new privilege here:
 * `goal_act` runs through the engine's executor path ({@link GoalEngineService.applyDirectorAction}),
 * `done`/`merge`/`propose` are refused, `passes` is only ever set by the verifier and the
 * instance only becomes done through {@link GoalEngineService.markDirectorDone} when every
 * criterion passed.
 */
@Injectable()
export class GoalDirectorToolsService implements DirectorToolsPort {
  /** `<goal>:<instance>:<turn>` → the `n` of the last generated `dir-<turn>-<n>` action id. */
  private readonly actionCounters = new Map<string, number>();
  /** Instances with a background verification in flight (one at a time). */
  private readonly verifying = new Map<string, Promise<void>>();

  constructor(
    private readonly registry: GoalDirectorRunRegistry,
    private readonly store: GoalDirectorStore,
    private readonly engine: GoalEngineService,
    private readonly catalog: GoalCatalogService,
    private readonly verifier: GoalVerifierService,
    private readonly facts: GoalFactsService,
  ) {}

  resolve(runId: string | undefined): DirectorRunRef | null {
    const found = this.registry.lookup(runId);
    return found
      ? {
          goalId: found.goalId,
          instanceKey: found.instanceKey,
          project: found.project,
          turn: found.turn,
        }
      : null;
  }

  private async journal(
    run: DirectorRunRef,
    kind: GoalJournalKind,
    text: string,
    extra: { actionId?: string; ok?: boolean; runId?: string } = {},
  ): Promise<void> {
    const entry: GoalJournalEntry = {
      ts: new Date().toISOString(),
      turn: run.turn,
      kind,
      text: text.slice(0, 4000),
      ...extra,
    };
    await this.store.appendJournal(run.goalId, run.instanceKey, entry);
  }

  async goalGet(run: DirectorRunRef): Promise<DirectorToolResult> {
    const state = await this.engine.directorState(run.goalId, run.instanceKey);
    if (!state) return fail("The goal or its instance no longer exists.");
    const { goal, cycle, instance, budgetLeft } = state;
    const [view, journal] = await Promise.all([
      this.store.view(run.goalId, run.instanceKey),
      this.store.readJournal(run.goalId, run.instanceKey, EVIDENCE_JOURNAL),
    ]);
    const payload = {
      goal: {
        id: goal.id,
        name: goal.name,
        outcome: goal.outcome,
        predicate: goal.predicate,
        ceiling: goal.ceiling,
        budget: goal.budget,
        cadence: goal.cadence,
        cycleHours: goal.cycleHours,
      },
      instance: {
        key: run.instanceKey,
        status: instance.status,
        parkedReason: instance.parkedReason,
        summary: instance.summary,
        wakeAt: instance.wakeAt,
        waitingOn: instance.waitingOn,
        steps: instance.steps,
        taskIds: instance.taskIds,
      },
      cycle: { index: cycle.index, startedAt: cycle.startedAt, deadlineAt: cycle.deadlineAt },
      budget: { runsUsed: instance.taskIds.length, left: budgetLeft, limits: goal.budget },
      criteria: view.criteria,
      ledger: view.ledger,
      journal,
      session: {
        turn: view.session.turn,
        turnsThisCycle: view.session.turnsThisCycle,
        stall: view.session.stall,
        replans: view.session.replans,
        modelLevel: view.session.modelLevel,
        pendingOperatorNotes: view.session.pendingOperatorNotes,
      },
    };
    return ok(JSON.stringify(payload, null, 2));
  }

  async catalogList(): Promise<DirectorToolResult> {
    return ok(JSON.stringify(await this.catalog.list(), null, 2));
  }

  async criteriaDefine(
    run: DirectorRunRef,
    criteria: DirectorCriterionInput[],
  ): Promise<DirectorToolResult> {
    const parsed = z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          text: z.string().min(1),
          verify: GoalCriterionVerifySchema,
        }),
      )
      .min(1)
      .safeParse(criteria);
    if (!parsed.success) {
      return fail(`Invalid criteria: ${parsed.error.issues[0]?.message ?? "invalid input"}`);
    }
    try {
      const all = await this.store.defineCriteria(run.goalId, run.instanceKey, parsed.data);
      await this.journal(
        run,
        "turn",
        `Criteria defined: ${parsed.data.map((c) => c.id).join(", ")}`,
      );
      return ok(`Criteria stored (${all.length} total):\n${criteriaLines(all)}`);
    } catch (error) {
      if (error instanceof GoalCriteriaError)
        return fail(`Refused (${error.reason}): ${error.message}`);
      return fail(`Could not store the criteria: ${errorText(error)}`);
    }
  }

  async ledgerWrite(run: DirectorRunRef, markdown: string): Promise<DirectorToolResult> {
    const stored = await this.store.writeLedger(run.goalId, run.instanceKey, markdown);
    return ok(
      stored.length < markdown.length
        ? `Ledger saved but truncated to ${stored.length} characters.`
        : `Ledger saved (${stored.length} characters).`,
    );
  }

  async journalAppend(run: DirectorRunRef, text: string): Promise<DirectorToolResult> {
    if (!text.trim()) return fail("Nothing to append.");
    await this.journal(run, "turn", text);
    return ok("Journal entry added.");
  }

  async goalAct(run: DirectorRunRef, action: unknown): Promise<DirectorToolResult> {
    const type =
      action && typeof action === "object" ? (action as { type?: unknown }).type : undefined;
    if (typeof type === "string" && REFUSED_ACTIONS.has(type as GoalActionType)) {
      return fail(
        `Refused: ${type} is not available to the director. ` +
          (type === "done"
            ? "Finish the goal by calling request_verification: the instance becomes done only when an independent verifier passes every criterion."
            : type === "merge"
              ? "Merging is the operator's: report that the PR is ready with a report action."
              : "Directional proposals belong to the classic planner; decide yourself and act, or report."),
      );
    }
    const withId = await this.withActionId(run, action);
    const parsed = GoalActionSchema.safeParse(withId);
    if (!parsed.success) {
      return fail(
        `Invalid action: ${parsed.error.issues.map((i) => `${i.path.join(".") || "action"}: ${i.message}`).join("; ")}`,
      );
    }
    const act: GoalAction = parsed.data;
    // Defence in depth: the type check above runs on the raw input, this one on the parsed one.
    if (REFUSED_ACTIONS.has(act.type)) return fail(`Refused: ${act.type}.`);
    try {
      const result = await this.engine.applyDirectorAction(run.goalId, run.instanceKey, act);
      await this.journal(run, "action", `${act.type}: ${result.text}`, {
        ...("actionId" in act ? { actionId: act.actionId } : {}),
        ok: result.applied,
      });
      return result.applied ? ok(result.text) : fail(`Not applied: ${result.text}`);
    } catch (error) {
      return fail(`The action failed: ${errorText(error)}`);
    }
  }

  /** Give an action that needs an `actionId` and has none a generated `dir-<turn>-<n>`. */
  private async withActionId(run: DirectorRunRef, action: unknown): Promise<unknown> {
    if (!action || typeof action !== "object") return action;
    const type = (action as { type?: unknown }).type;
    const needsId =
      type === "start-task" || type === "run-loop" || type === "pr-action" || type === "message";
    if (!needsId || "actionId" in action) return action;
    const key = `${run.goalId}:${run.instanceKey}:${run.turn}`;
    let n = this.actionCounters.get(key);
    if (n === undefined) {
      // After an API restart: continue past what this turn's journal already holds.
      const journal = await this.store.readJournal(run.goalId, run.instanceKey, 500);
      n = journal.filter((e) => e.kind === "action" && e.turn === run.turn).length;
    }
    n += 1;
    this.actionCounters.set(key, n);
    return { ...action, actionId: `dir-${run.turn}-${n}` };
  }

  async getRun(
    run: DirectorRunRef,
    input: { taskId?: string; runId?: string },
  ): Promise<DirectorToolResult> {
    const wanted = input.taskId ?? input.runId;
    if (!wanted) return fail("Give taskId or runId.");
    const state = await this.engine.directorState(run.goalId, run.instanceKey);
    if (!state) return fail("The goal or its instance no longer exists.");
    // Only this instance's own tasks / runs: the facts are collected from its taskIds.
    const facts = await this.facts.collect({
      goal: state.goal,
      instanceKey: run.instanceKey,
      instance: state.instance,
      now: new Date(),
    });
    const fact = taskFactsOf(facts).find((t) => t.id === wanted || t.runId === wanted);
    if (!fact) return fail(`${wanted} is not a task or run of this goal instance.`);
    return ok(
      JSON.stringify(
        {
          taskId: fact.id,
          runId: fact.runId,
          status: fact.status,
          state: fact.state,
          outcome: fact.outcome,
          summary: fact.summary?.slice(0, RUN_SUMMARY_MAX),
          error: fact.error,
          reason: fact.reason,
        },
        null,
        2,
      ),
    );
  }

  /**
   * Start a verification in the BACKGROUND and return at once: the verifier run takes minutes and
   * must not hold the director's MCP call (or its turn) open. One per instance at a time. The
   * verdicts land in the criteria and the journal, and the instance is woken so the next director
   * turn sees them (the wake brief shows criteria with status). When every criterion passed the
   * background task marks the instance done, exactly as the blocking version did.
   */
  async requestVerification(
    run: DirectorRunRef,
    criterionIds?: string[],
  ): Promise<DirectorToolResult> {
    const instKey = `${run.goalId}:${run.instanceKey}`;
    if (this.verifying.has(instKey)) return fail("A verification is already running.");
    const state = await this.engine.directorState(run.goalId, run.instanceKey);
    if (!state) return fail("The goal or its instance no longer exists.");
    const criteria = await this.store.readCriteria(run.goalId, run.instanceKey);
    if (criteria.length === 0) return fail("No criteria are defined yet: call criteria_define.");
    const unknown = (criterionIds ?? []).filter((id) => !criteria.some((c) => c.id === id));
    if (unknown.length) return fail(`Unknown criterion id(s): ${unknown.join(", ")}.`);
    const wanted = criterionIds?.length
      ? criteria.filter((c) => criterionIds.includes(c.id))
      : criteria;
    const open = wanted.filter((c) => !c.passes);
    const operator = open.filter((c) => c.verify.kind === "operator");
    const judged = open.filter((c) => c.verify.kind !== "operator");

    const lines: string[] = [];
    for (const c of wanted.filter((x) => x.passes)) lines.push(`${c.id}: already passed.`);
    for (const c of operator) {
      lines.push(`${c.id}: needs the operator (${c.verify.spec}) — not verified by the verifier.`);
      await this.journal(run, "escalate", `Criterion ${c.id} needs the operator: ${c.verify.spec}`);
    }
    if (judged.length === 0) {
      lines.push(...(await this.settle(run)));
      return ok(lines.join("\n"));
    }

    const task = this.verifyInBackground(run, state, judged).finally(() => {
      this.verifying.delete(instKey);
    });
    this.verifying.set(instKey, task);
    lines.push(
      `Verification of ${judged.map((c) => c.id).join(", ")} started in the background. ` +
        "Do not wait for it: the verdicts arrive in the criteria and in your next wake brief. " +
        "Finish this turn.",
    );
    return ok(lines.join("\n"));
  }

  /** Resolves when the instance's background verification (if any) has finished. */
  async whenVerificationIdle(run: DirectorRunRef): Promise<void> {
    await this.verifying.get(`${run.goalId}:${run.instanceKey}`);
  }

  /** The verifier run itself; never throws (it runs detached). Wakes the instance when done. */
  private async verifyInBackground(
    run: DirectorRunRef,
    state: NonNullable<Awaited<ReturnType<GoalEngineService["directorState"]>>>,
    judged: GoalCriterion[],
  ): Promise<void> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), VERIFY_TIMEOUT_MS);
    try {
      const verdicts = await this.verifier.verify({
        goal: state.goal,
        instanceKey: run.instanceKey,
        project: run.project,
        criteria: judged.map((c) => ({
          id: c.id,
          // `command` criteria are judged for now (no command runner): the spec rides along.
          text: c.verify.kind === "command" ? `${c.text}\n(check: ${c.verify.spec})` : c.text,
        })),
        evidence: await this.evidence(run, state),
        signal: abort.signal,
        recordRun: (runId) => this.engine.recordDirectorRun(run.goalId, run.instanceKey, runId),
      });
      await this.store.recordVerdicts(
        run.goalId,
        run.instanceKey,
        verdicts,
        new Date().toISOString(),
      );
      for (const v of verdicts) {
        await this.journal(
          run,
          "verify",
          `${v.id}: ${v.passes ? "pass" : "fail"} — ${v.evidence}`,
          {
            ok: v.passes,
          },
        );
      }
      await this.settle(run);
    } catch (error) {
      const message = abort.signal.aborted
        ? "the verification did not finish in time; ask again later"
        : errorText(error);
      await this.journal(run, "verify", `Verification could not run: ${message}`, {
        ok: false,
      }).catch(() => undefined);
    } finally {
      clearTimeout(timer);
      await this.engine.wakeDirector(run.goalId, run.instanceKey).catch(() => undefined);
    }
  }

  /** When every criterion passed, finish the instance; returns the status lines. */
  private async settle(run: DirectorRunRef): Promise<string[]> {
    const after = await this.store.readCriteria(run.goalId, run.instanceKey);
    if (after.length > 0 && after.every((c) => c.passes)) {
      const summary = `All ${after.length} criteria verified.`;
      const done = await this.engine.markDirectorDone(run.goalId, run.instanceKey, summary);
      await this.journal(run, "verify", `${summary}${done ? " Goal instance done." : ""}`, {
        ok: true,
      });
      return [done ? `${summary} The goal is done.` : summary];
    }
    const left = after.filter((c) => !c.passes).map((c) => c.id);
    return [`Still open: ${left.join(", ")}.`];
  }

  /** What the verifier judges from: the ledger, the last journal entries and the task facts. */
  private async evidence(
    run: DirectorRunRef,
    state: NonNullable<Awaited<ReturnType<GoalEngineService["directorState"]>>>,
  ): Promise<string> {
    const [ledger, journal, facts] = await Promise.all([
      this.store.readLedger(run.goalId, run.instanceKey),
      this.store.readJournal(run.goalId, run.instanceKey, EVIDENCE_JOURNAL),
      this.facts.collect({
        goal: state.goal,
        instanceKey: run.instanceKey,
        instance: state.instance,
        now: new Date(),
      }),
    ]);
    const tasks = taskFactsOf(facts).map(
      (t) =>
        `- ${t.id} [${t.state}${t.outcome ? `/${t.outcome}` : ""}]${t.runId ? ` run ${t.runId}` : ""}: ${(t.summary ?? t.error ?? "").slice(0, RUN_SUMMARY_MAX)}`,
    );
    return [
      "## Ledger",
      ledger || "(empty)",
      "",
      `## Journal (last ${EVIDENCE_JOURNAL}, oldest first)`,
      ...[...journal].reverse().map((e) => `[${e.ts}] ${e.kind}: ${e.text}`),
      "",
      "## Task and run facts",
      ...(tasks.length ? tasks : ["(none)"]),
    ].join("\n");
  }

  async finishTurn(
    run: DirectorRunRef,
    input: DirectorFinishTurnInput,
  ): Promise<DirectorToolResult> {
    const now = new Date();
    let nextWakeAt: string | undefined;
    if (input.nextWakeAt) {
      const ms = Date.parse(input.nextWakeAt);
      if (Number.isNaN(ms)) return fail("nextWakeAt must be an ISO date-time.");
      // The same floor as a planner `wait`: no re-waking every tick.
      nextWakeAt = new Date(Math.max(ms, now.getTime() + WAKE_FLOOR_MS)).toISOString();
    }
    const summary = input.summary.trim();
    if (!summary) return fail("summary is required.");
    await this.store.updateSession(run.goalId, run.instanceKey, (s) => {
      s.lastSummary = summary;
      if (nextWakeAt) s.nextWakeAt = nextWakeAt;
      else delete s.nextWakeAt;
      s.pendingTurnResult = {
        turn: run.turn,
        summary,
        progress: input.progress,
        ...(nextWakeAt ? { nextWakeAt } : {}),
        ...(input.question?.trim() ? { question: input.question.trim().slice(0, 2000) } : {}),
        at: now.toISOString(),
      };
    });
    await this.journal(run, "turn", `${summary}${input.progress ? "" : " (no progress)"}`, {
      ok: input.progress,
    });
    return ok("Turn recorded. Stop now: do not start more work this turn.");
  }
}

function criteriaLines(criteria: GoalCriterion[]): string {
  return criteria
    .map((c) => `- ${c.id} [${c.verify.kind}] ${c.passes ? "PASS" : "open"}: ${c.text}`)
    .join("\n");
}
