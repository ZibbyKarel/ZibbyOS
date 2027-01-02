import * as path from "node:path";
import { Injectable, Logger, Optional } from "@nestjs/common";
import type {
  AgentRun,
  BlackboardRecord,
  DepartmentId,
  LoopRun,
  Note,
  NoteType,
  Project,
  RunOutcome,
  WorkflowRun,
} from "@zibby/contracts";
import {
  BLACKBOARD_BODY_MAX,
  BLACKBOARD_TITLE_MAX,
  BLACKBOARD_TITLE_MIN,
  RunOutcomeSchema,
} from "@zibby/contracts";
import { AgentRunnerService } from "../agents/agent-runner.service";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { BOARD_TTL_MS } from "../blackboard/blackboard-tools.service";
import { BlackboardStore, type BoardEntry } from "../blackboard/blackboard.store";
import { collisionResistantId } from "../shared/file-storage";
import { visible } from "../shared/text/visible-text";
import { LoopRunnerService } from "../loops/loop-runner.service";
import { WorkflowRunnerService } from "../workflows/workflow-runner.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { ChatTranscriptStore } from "../chat/chat-transcript.store";
import { fileExists, writeFileAtomic } from "../shared/file-storage/file-utils";
import {
  type BoardInsight,
  ClaudeCliDistiller,
  type Learning,
  type RunDigest,
  capTags,
} from "./claude-cli-distiller";
import { MemoryImportService } from "./memory-import.service";
import { departmentShelfId } from "./department-shelf";
import { lessonLine } from "./project-lessons";
import { SECTION_PROJECT_MARK } from "./run-wall";
import {
  DuplicateNoteError,
  SimilarNoteError,
  VaultService,
  ownerProjectOf,
} from "./vault.service";

/**
 * Union of unique tags across a batch of learnings (Fáze 3), capped to 8 (first seen) and sorted for a stable
 * digest note. Exported for unit testing.
 */
export function mergeLearningTags(learnings: Learning[]): string[] {
  return capTags(learnings.flatMap((l) => l.tags)).sort();
}

/**
 * The batch's shared `type`, or `undefined` when the learnings span more than one
 * kind — a digest note covering several categories isn't honestly any single one.
 * Exported for unit testing.
 */
export function mergeLearningType(learnings: Learning[]): NoteType | undefined {
  const types = new Set(learnings.map((l) => l.type));
  return types.size === 1 ? [...types][0] : undefined;
}

/** Marker written into a run's cwd once it has been distilled (at-most-once intake). */
const MARKER = "memory-distilled.json";
/** Cap on the excerpt fed per run — keeps the batch prompt bounded. */
const EXCERPT_LIMIT = 1200;
/**
 * Never feed more than this many runs to one nightly pass. The rest stay UNMARKED
 * and carry to the next pass — nothing is dropped, only deferred (logged, not silent).
 */
const MAX_RUNS_PER_PASS = 30;
/** Blackboard records of one project fed to one reflection; the rest wait for the next night. */
const MAX_BOARD_CANDIDATES = 20;

/**
 * Worth keeping: used by two other runs, an answer its asker confirmed, or pinned by the
 * operator. Reading is no proof of truth, so the operator sees every result as an `insight`.
 */
export function isBoardCandidate(record: BoardEntry, all: readonly BoardEntry[]): boolean {
  if (record.type !== "finding" && record.type !== "answer") return false;
  if (record.status === "promoted" || record.reflected) return false;
  if (record.pinned || record.readers >= 2) return true;
  return (
    record.type === "answer" &&
    all.some((r) => r.id === record.threadId && r.resolvedBy === "agent")
  );
}

const TERMINAL_AGENT = new Set<AgentRun["status"]>(["done", "error", "interrupted"]);
const TERMINAL_WORKFLOW = new Set<WorkflowRun["status"]>(["done", "failed"]);
const TERMINAL_LOOP = new Set<LoopRun["status"]>(["done", "failed"]);

interface Candidate {
  cwd: string;
  projectId: string | null;
  summary: RunDigest;
  /**
   * The owning department (F4a), resolved from the run's agent/workflow
   * `department`. `null` when the run has no owner (unowned agent/workflow)
   * or no owner path exists at all (loop/chat/raw-note candidates — correction
   * #4: those reference no owned entity in F1).
   */
  departmentId: DepartmentId | null;
  /** Set for chat conversations (no run `cwd`); drives the incremental marker. */
  chatId?: string;
  /** Message count distilled through, persisted on the chat marker after filing. */
  chatCount?: number;
  /**
   * Set for a raw ("halda") vault note (Fáze 107) — like `chatId`, a note has no
   * run `cwd` either. Marks this candidate for the DEDICATED per-note triage path
   * in {@link MemoryDistillerService.distill} rather than the batch digest flow;
   * idempotency is the note's own `triagedAt` frontmatter, not a marker file.
   */
  noteId?: string;
}

/**
 * Nightly memory distillation (the system-owned "learn from every run"). Agents
 * stay memory-blind: this sweeps the terminal workflow/agent/loop runs that haven't
 * been distilled yet, has a cheap model extract DURABLE learnings, and files them as
 * one digest knowledge note linked from each contributing project MOC. It is the
 * output-side mirror of grounding — the system reads learnings OUT just as grounding
 * writes context IN, without any agent knowing a vault exists.
 *
 * Lives ABOVE the runners + the vault (consumes both), like {@link RunRecorderService}
 * and the briefer — so it can never close a Nest DI cycle through MemoryModule.
 * Dispatched by the scheduler's `memory-distill` target (a system automation).
 */
@Injectable()
export class MemoryDistillerService {
  private readonly logger = new Logger(MemoryDistillerService.name);

  constructor(
    private readonly vault: VaultService,
    private readonly distiller: ClaudeCliDistiller,
    private readonly agents: AgentRunnerService,
    private readonly workflows: WorkflowRunnerService,
    private readonly loops: LoopRunnerService,
    private readonly projects: ProjectsStorageService,
    private readonly chat: ChatTranscriptStore,
    private readonly importer: MemoryImportService,
    private readonly agentsStore: AgentsStorageService,
    private readonly workflowsStore: WorkflowsStorageService,
    @Optional() private readonly board?: BlackboardStore,
  ) {}

  /**
   * Run one distillation pass; returns a `memory-distill:<count>` ref. NEVER throws —
   * the scheduler tick must survive a bad model call or a missing artifact, so every
   * failure is swallowed (fail-open, like the briefer).
   */
  async distill(now: Date = new Date()): Promise<string> {
    const ref = await this.distillRuns(now);
    await this.reflectBoard(now);
    return ref;
  }

  private async distillRuns(now: Date): Promise<string> {
    // Front-phase (phase 112): ingest anything already staged in the halda import
    // queue BEFORE gathering candidates below, so the freshly-created raw notes
    // are present for `triageRawNotes()` later in this SAME pass — no separate
    // triage code needed, the existing sweep just sees more raw notes. Fail-open:
    // an ingest error must never abort the nightly tick.
    try {
      await this.importer.ingestQueue();
    } catch (error) {
      this.logger.warn(`import ingest failed: ${String(error)}`);
    }

    try {
      const all = await this.gather();
      // Raw vault notes (Fáze 107) take a DEDICATED per-note triage path — they
      // have no run `cwd` and their fate (durable/noise) is decided individually,
      // not merged into the shared run/chat digest below.
      const runCandidates = all.filter((c) => c.noteId === undefined);
      const noteCandidates = all.filter((c) => c.noteId !== undefined);

      let learningsCount = 0;
      if (runCandidates.length > 0) {
        const learnings = await this.distiller.distill(runCandidates.map((c) => c.summary));
        if (learnings.length > 0) await this.fileDigest(now, learnings, runCandidates);

        // Mark only AFTER the digest is filed: a crash before this re-considers
        // the batch next pass (at-least-once — a duplicated digest line is
        // harmless, a silently dropped learning is not).
        await Promise.all(
          runCandidates.map((c) =>
            c.chatId !== undefined
              ? this.chat.markDistilled(c.chatId, c.chatCount ?? 0, now)
              : this.markDistilled(c.cwd),
          ),
        );
        learningsCount = learnings.length;
      }

      const triagedCount =
        noteCandidates.length > 0 ? await this.triageRawNotes(noteCandidates, now) : 0;

      const total = runCandidates.length + noteCandidates.length;
      if (total === 0) return "memory-distill:0";
      this.logger.log(
        `distilled ${runCandidates.length} run(s) → ${learningsCount} learning(s); triaged ${triagedCount}/${noteCandidates.length} raw note(s)`,
      );
      return `memory-distill:${total}`;
    } catch (error) {
      this.logger.warn(`memory distillation failed: ${String(error)}`);
      return "memory-distill:error";
    }
  }

  /**
   * Promote what proved useful on the agent blackboard, one project (or project-less domain)
   * at a time. No candidates means no model call; any failure leaves the records as they are,
   * so they are tried again the next night.
   */
  private async reflectBoard(now: Date): Promise<void> {
    if (!this.board) return;
    try {
      const all = await this.board.list();
      const groups = new Map<string, BoardEntry[]>();
      for (const record of all.filter((r) => isBoardCandidate(r, all))) {
        const key = JSON.stringify([record.domain, record.projectId ?? null]);
        const group = groups.get(key) ?? [];
        if (group.length < MAX_BOARD_CANDIDATES) groups.set(key, [...group, record]);
      }
      for (const candidates of groups.values()) {
        await this.promoteGroup(this.board, candidates, now).catch((error) =>
          this.logger.warn(`blackboard promotion failed: ${String(error)}`),
        );
      }
    } catch (error) {
      this.logger.warn(`blackboard reflection failed: ${String(error)}`);
    }
  }

  private async promoteGroup(
    board: BlackboardStore,
    candidates: BoardEntry[],
    now: Date,
  ): Promise<void> {
    const first = candidates[0];
    if (!first) return;
    const ids = new Set(candidates.map((c) => c.id));
    const reflected = await this.distiller.reflect(candidates);
    if (!reflected) return;
    const insights = reflected.flatMap((raw): BoardInsight[] => {
      const title = visible(raw.title, BLACKBOARD_TITLE_MAX)
        .replace(/\s+/g, " ")
        .replaceAll("@", "＠")
        .trim();
      const body = visible(raw.body, BLACKBOARD_BODY_MAX).replaceAll("@", "＠");
      const sources = raw.sources.filter((id) => ids.has(id));
      return title.length >= BLACKBOARD_TITLE_MIN && body && sources.length > 0
        ? [{ title, body, sources }]
        : [];
    });
    // The operator asked for a pinned record, so it is filed as written when the model left it out.
    const used = new Set(insights.flatMap((i) => i.sources));
    for (const { id, title, body } of candidates.filter((c) => c.pinned && !used.has(c.id))) {
      insights.push({ title, body, sources: [id] });
      used.add(id);
    }
    if (insights.length > 0) await this.fileInsights(now, first, insights);
    for (const insight of insights) {
      const id = collisionResistantId("bb");
      const record: BlackboardRecord = {
        ...insight,
        id,
        type: "insight",
        threadId: id,
        ...(first.projectId ? { projectId: first.projectId } : {}),
        domain: first.domain,
        author: { kind: "system" },
        status: "open",
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + BOARD_TTL_MS.insight).toISOString(),
      };
      await board.post(record);
    }
    for (const source of used) await board.setStatus(source, "promoted", { kind: "system" });
    await board.markReflected(candidates.map((c) => c.id).filter((id) => !used.has(id)));
  }

  /**
   * Into mozek: a project's insights into its note's lessons; the rest (no project, or no
   * project note) into a digest of their own, personal apart from work.
   */
  private async fileInsights(
    now: Date,
    scope: BoardEntry,
    insights: BoardInsight[],
  ): Promise<void> {
    const day = now.toISOString().slice(0, 10);
    const { projectId, domain } = scope;
    if (projectId) {
      const written = await this.vault.appendLessons(
        projectId,
        insights.map((i) => lessonLine(`${i.title}: ${i.body}`, "blackboard", day)),
      );
      // Throwing keeps the records unpromoted.
      if (written?.full) throw new Error(`the lessons section of ${projectId} is full`);
      if (written) return;
    }
    const personal = domain === "personal";
    const id = `distilled-${day}-board${personal ? "-personal" : ""}`;
    const sections = this.renderSections(
      insights.map((i) => ({
        title: i.title,
        body: i.body,
        type: "fact",
        tags: [],
        ...(projectId ? { project: projectId } : {}),
      })),
      new Set(projectId ? [projectId] : []),
    );
    try {
      await this.vault.createNote({
        id,
        tier: "knowledge",
        title: `Poznatky z nástěnky — ${day}${personal ? " (osobní)" : ""}`,
        body: sections,
        frontmatter: {
          distilledAt: now.toISOString(),
          ...(personal ? { domain: "personal" } : {}),
        },
      });
    } catch (error) {
      if (!(error instanceof DuplicateNoteError)) throw error;
      await this.vault.appendToNote(id, sections);
    }
  }

  /**
   * Terminal, not-yet-distilled runs across all three runners + incremental chats
   * + raw ("halda") vault notes pending triage (Fáze 107) — capped per pass. All
   * four sources share the SAME `MAX_RUNS_PER_PASS` cap and defer-never-drop
   * posture: overflow is deferred (logged), never silently dropped.
   */
  private async gather(): Promise<Candidate[]> {
    const out: Candidate[] = [];
    let deferred = 0;

    const consider = async (
      cwd: string,
      projectId: string | null,
      departmentId: DepartmentId | null,
      build: () => Promise<RunDigest>,
    ): Promise<void> => {
      if (await this.isDistilled(cwd)) return;
      if (out.length >= MAX_RUNS_PER_PASS) {
        deferred++;
        return;
      }
      out.push({ cwd, projectId, departmentId, summary: await build() });
    };

    for (const run of await this.workflows.listAll().catch((): WorkflowRun[] => [])) {
      if (!TERMINAL_WORKFLOW.has(run.status)) continue;
      const projectId = run.projectId ?? (await this.byPath(run.projectPath));
      const departmentId =
        (await this.workflowsStore.get(run.workflowId).catch(() => null))?.department ?? null;
      await consider(run.cwd, projectId, departmentId, () =>
        this.summarizeWorkflow(run, projectId),
      );
    }
    for (const run of await this.agents.listAll().catch((): AgentRun[] => [])) {
      if (!TERMINAL_AGENT.has(run.status)) continue;
      const projectId = run.projectId ?? (await this.byRef(run.project));
      const departmentId =
        (await this.agentsStore.get(run.agentId).catch(() => null))?.departments?.[0] ?? null;
      await consider(run.cwd, projectId, departmentId, () => this.summarizeAgent(run, projectId));
    }
    for (const run of await this.loops.listAll().catch((): LoopRun[] => [])) {
      if (!TERMINAL_LOOP.has(run.status)) continue;
      const projectId = await this.byPath(run.projectPath);
      // Correction #4: loop runs reference no owned entity (loops were not given
      // `department` in F1) — no owner path, always null.
      await consider(run.cwd, projectId, null, async () => this.summarizeLoop(run, projectId));
    }
    // Chat conversations distill INCREMENTALLY (a thread is long-lived): only messages
    // past the marker's count are fed, and the count is advanced after filing.
    for (const id of await this.chat.listConversationIds().catch((): string[] => [])) {
      const distilled = await this.chat.distilledCount(id);
      const summary = await this.summarizeChat(id, distilled);
      if (!summary) continue;
      if (out.length >= MAX_RUNS_PER_PASS) {
        deferred++;
        continue;
      }
      // Chat conversations have no owner path — always null (correction #4).
      out.push({
        cwd: "",
        projectId: null,
        departmentId: null,
        chatId: id,
        chatCount: summary.count,
        summary: summary.digest,
      });
    }

    // Raw ("halda") notes: idempotency is the note's own `triagedAt` frontmatter
    // (a note has no run `cwd` for the file marker) — skip anything already
    // triaged before it ever reaches the cap check.
    for (const note of await this.vault.rawNotes().catch((): Note[] => [])) {
      if (note.frontmatter?.triagedAt !== undefined) continue;
      if (out.length >= MAX_RUNS_PER_PASS) {
        deferred++;
        continue;
      }
      out.push({
        cwd: "",
        projectId: ownerProjectOf(note.frontmatter ?? {}) ?? null,
        // Raw notes have no owner path either (correction #4) — always null.
        departmentId: null,
        noteId: note.id,
        summary: {
          kind: "note",
          id: note.id,
          name: note.title,
          status: "raw",
          excerpt: (note.body ?? "").slice(0, EXCERPT_LIMIT),
        },
      });
    }

    if (deferred > 0) {
      this.logger.log(`distill cap reached — deferring ${deferred} run(s) to the next pass`);
    }
    return out;
  }

  /**
   * The engine-written `output/summary.md` (outcome + `## Summary` prose), or null for older runs
   * / a missing or empty file. Skips the frontmatter and facts table so the excerpt budget goes to
   * the meaningful part. Content is still untrusted — the digest envelope fences it downstream.
   */
  private async readRunSummary(
    runId: string,
  ): Promise<{ outcome?: RunOutcome; excerpt: string } | null> {
    try {
      const file = await this.workflows.readArtifact(runId, "summary.md");
      const raw = file?.content ?? "";
      const body = /^## Summary[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(raw)?.[1]?.trim();
      if (!body) return null;
      const outcome = RunOutcomeSchema.safeParse(/^outcome:[ \t]*(\S+)/m.exec(raw)?.[1]);
      const head = outcome.success ? `outcome: ${outcome.data}\n` : "";
      return {
        ...(outcome.success ? { outcome: outcome.data } : {}),
        excerpt: `${head}${body}`.slice(0, EXCERPT_LIMIT),
      };
    } catch {
      return null; // no summary (older run) or unreadable — caller falls back
    }
  }

  private async summarizeWorkflow(run: WorkflowRun, projectId: string | null): Promise<RunDigest> {
    const summary = await this.readRunSummary(run.workflowRunId);
    if (summary) {
      return {
        kind: "workflow",
        id: run.workflowRunId,
        name: run.workflowId,
        status: run.status,
        ...(projectId ? { project: projectId } : {}),
        ...(summary.outcome ? { outcome: summary.outcome } : {}),
        excerpt: summary.excerpt,
      };
    }
    // No fixed artifact-name list: `readLatestArtifact` walks the WORKFLOW'S OWN
    // phases (reverse order) so a non-delivery shape — research, audit, whatever
    // a future workflow produces — is distilled too, not just the delivery loop.
    const artifact = await this.workflows.readLatestArtifact(run.workflowRunId).catch(() => null);
    const excerpt = artifact?.content.slice(0, EXCERPT_LIMIT) ?? "";
    return {
      kind: "workflow",
      id: run.workflowRunId,
      name: run.workflowId,
      status: run.status,
      ...(projectId ? { project: projectId } : {}),
      excerpt,
    };
  }

  private async summarizeAgent(run: AgentRun, projectId: string | null): Promise<RunDigest> {
    const log = await this.agents
      .readLog(run.runId, 0)
      .then((chunk) => chunk.content)
      .catch(() => "");
    return {
      kind: "agent",
      id: run.runId,
      name: run.agentId,
      status: run.status,
      ...(projectId ? { project: projectId } : {}),
      // The tail carries the run's outcome; the head is boilerplate startup.
      excerpt: log.slice(-EXCERPT_LIMIT),
    };
  }

  private summarizeLoop(run: LoopRun, projectId: string | null): RunDigest {
    const last = run.iterations.at(-1);
    const verdict = last
      ? `verifier(${last.verifier.kind}) satisfied=${last.verifier.satisfied}: ${last.verifier.output}`
      : "";
    return {
      kind: "loop",
      id: run.loopRunId,
      name: run.loopId,
      status: run.status,
      ...(projectId ? { project: projectId } : {}),
      excerpt: verdict.slice(0, EXCERPT_LIMIT),
    };
  }

  /**
   * Reduce the not-yet-distilled tail of a conversation to a digest. Returns null when
   * there are no new messages (nothing to distill) so the pass skips it cheaply.
   */
  private async summarizeChat(
    id: string,
    distilledCount: number,
  ): Promise<{ digest: RunDigest; count: number } | null> {
    const transcript = await this.chat.readTranscript(id).catch(() => null);
    if (!transcript || transcript.messages.length <= distilledCount) return null;
    const fresh = transcript.messages.slice(distilledCount);
    const excerpt = fresh
      .map((m) => `${m.role === "user" ? "Operátor" : "ZIBBY"}: ${m.text}`)
      .join("\n")
      .slice(-EXCERPT_LIMIT);
    return {
      digest: { kind: "chat", id, name: "konverzace", status: "done", excerpt },
      count: transcript.messages.length,
    };
  }

  /**
   * File the batch as one digest knowledge note + link it from each project MOC.
   * `createNote` runs with `dedupe: true` (Fáze 3): if today's fresh id collides
   * with a note written by an earlier pass THE SAME DAY, that's an exact-id
   * `DuplicateNoteError` — append as before. If instead it scores as a near-
   * duplicate of a PAST day's digest (`SimilarNoteError`), merge into that
   * existing note rather than filing a fresh one, and link/append point at it.
   */
  private async fileDigest(
    now: Date,
    learnings: Learning[],
    candidates: Candidate[],
  ): Promise<void> {
    const day = now.toISOString().slice(0, 10);
    const noteId = `distilled-${day}`;
    const tags = mergeLearningTags(learnings);
    const type = mergeLearningType(learnings);
    const frontmatter = {
      distilledAt: now.toISOString(),
      runs: candidates.length,
      learnings: learnings.length,
    };
    // The batch's own projects: the only ones a section may be marked with or linked from.
    const projectIds = new Set(
      candidates.map((c) => c.projectId).filter((id): id is string => Boolean(id)),
    );
    let filedId = noteId;
    try {
      await this.vault.createNote({
        id: noteId,
        tier: "knowledge",
        title: `Destilace paměti — ${day}`,
        body: this.render(day, learnings, projectIds),
        frontmatter,
        ...(type !== undefined ? { type } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        dedupe: true,
      });
    } catch (error) {
      if (error instanceof SimilarNoteError) {
        filedId = error.existingId;
        await this.vault.appendToNote(filedId, this.renderSections(learnings, projectIds));
      } else if (error instanceof DuplicateNoteError) {
        // A second pass the same day appends (never replaces) so the morning's
        // learnings survive an evening top-up.
        await this.vault.appendToNote(noteId, this.renderSections(learnings, projectIds));
      } else {
        throw error;
      }
    }

    for (const projectId of projectIds) {
      await this.vault.updateIndex(projectId, filedId, `Destilace — ${day}`).catch((error) => {
        this.logger.warn(`could not link ${filedId} from ${projectId}: ${String(error)}`);
      });
    }

    // F4a: link the digest from every contributing department's shelf too — a
    // missing shelf is auto-created by `updateIndex`, and a write failure is
    // logged but never blocks filing (the digest itself is already durable).
    const departmentIds = [
      ...new Set(
        candidates.map((c) => c.departmentId).filter((id): id is DepartmentId => Boolean(id)),
      ),
    ];
    for (const departmentId of departmentIds) {
      const shelfId = departmentShelfId(departmentId);
      await this.vault.updateIndex(shelfId, filedId, `Destilace — ${day}`).catch((error) => {
        this.logger.warn(`could not link ${filedId} from ${shelfId}: ${String(error)}`);
      });
    }
    await this.vault
      .appendDaily(
        `paměť destilována → [[${filedId}]] (${candidates.length} běhů, ${learnings.length} poznatků)`,
      )
      .catch((error) => this.logger.warn(`could not append daily distill line: ${String(error)}`));
  }

  private render(day: string, learnings: Learning[], projectIds: ReadonlySet<string>): string {
    return [
      `Poznatky destilované z dokončených běhů (${day}).`,
      this.renderSections(learnings, projectIds),
    ].join("\n\n");
  }

  /**
   * One `## ` section per learning, marked with its project when the batch holds it. Model
   * text cannot fake a mark or open a section of its own (Law 4): comment openers are
   * defanged, the title is one line and a `## ` heading in a body is demoted.
   */
  private renderSections(learnings: Learning[], projectIds: ReadonlySet<string>): string {
    const defang = (text: string): string => text.replaceAll("<!--", "‹!--");
    return learnings
      .map((l) => {
        const title = defang(l.title.replace(/\s+/g, " "));
        const body = defang(l.body).replace(/^## /gm, "### ");
        const mark =
          l.project && projectIds.has(l.project) ? `${SECTION_PROJECT_MARK(l.project)}\n\n` : "";
        return `## ${title}\n\n${mark}${body}`;
      })
      .join("\n\n");
  }

  /**
   * Triage every raw-note candidate in turn (Fáze 107). FAIL-OPEN per note: a
   * single failure (thrown by the triage call itself or by the vault write) is
   * logged and skipped — the note is left untouched (no `triagedAt`, so it is
   * reconsidered next pass) rather than aborting the rest of the batch.
   */
  private async triageRawNotes(candidates: Candidate[], now: Date): Promise<number> {
    let triaged = 0;
    for (const candidate of candidates) {
      if (!candidate.noteId) continue;
      try {
        await this.triageOne(candidate.noteId, candidate.summary, candidate.projectId, now);
        triaged++;
      } catch (error) {
        this.logger.warn(`raw-note triage failed for ${candidate.noteId}: ${String(error)}`);
      }
    }
    return triaged;
  }

  /**
   * Triage one raw note: durable → condense body/title/type/tags in place, clear
   * `raw`, link related notes; noise → clear `raw`, tag `triaged-noise`. Either
   * way the note gets a `triagedAt` stamp (idempotency — see {@link gather}) and
   * exactly one daily line. NEVER deletes the note. A `null` verdict (model
   * unavailable/unparsable — mirrors {@link ClaudeCliDistiller.distill}'s own
   * empty-learnings fallback) is treated as noise rather than left to retry
   * forever.
   */
  private async triageOne(
    noteId: string,
    digest: RunDigest,
    projectId: string | null,
    now: Date,
  ): Promise<void> {
    const stamp = now.toISOString();
    const verdict = await this.distiller.triageNote({
      id: noteId,
      title: digest.name,
      body: digest.excerpt,
    });

    if (!verdict || verdict.verdict === "noise") {
      const tags = [...new Set([...(verdict?.tags ?? []), "triaged-noise"])];
      await this.vault.updateNote(noteId, { frontmatter: { triagedAt: stamp, raw: false, tags } });
      await this.vault
        .appendDaily(`poznámka [[${noteId}]] vytříděna jako šum`)
        .catch((error) => this.logger.warn(`could not append daily triage line: ${String(error)}`));
      return;
    }

    await this.vault.updateNote(noteId, {
      title: verdict.title,
      body: verdict.body,
      frontmatter: {
        triagedAt: stamp,
        raw: false,
        ...(verdict.type !== undefined ? { type: verdict.type } : {}),
        ...(verdict.tags.length > 0 ? { tags: verdict.tags } : {}),
      },
    });
    await this.linkRelated(noteId, projectId, verdict.title, verdict.tags);
    await this.vault
      .appendDaily(`poznámka [[${noteId}]] vytříděna do paměti`)
      .catch((error) => this.logger.warn(`could not append daily triage line: ${String(error)}`));
  }

  /**
   * Link a freshly-triaged durable note into the vault graph (Fáze 107). When
   * the note has an owning project, reuse the exact `updateIndex` MOC call
   * {@link fileDigest} uses. Otherwise fall back to `search()` restricted to
   * `index()`'s entry points (the vault's MOCs) — the first topical match, by
   * title/tags, gets a `[[noteId]]` line. Best-effort: a miss or a lookup
   * failure is silently a no-op, never surfaced to the caller.
   */
  private async linkRelated(
    noteId: string,
    projectId: string | null,
    title: string,
    tags: string[],
  ): Promise<void> {
    if (projectId) {
      await this.vault.updateIndex(projectId, noteId, "Vytříděno z paměti").catch((error) => {
        this.logger.warn(`could not link ${noteId} from ${projectId}: ${String(error)}`);
      });
      return;
    }
    const query = [title, ...tags].filter(Boolean).join(" ").trim();
    if (!query) return;
    try {
      const [entries, hits] = await Promise.all([this.vault.index(), this.vault.search(query)]);
      const mocIds = new Set(entries.map((e) => e.id));
      const target = hits.find((h) => h.id !== noteId && mocIds.has(h.id));
      if (!target) return;
      await this.vault.updateIndex(target.id, noteId).catch((error) => {
        this.logger.warn(`could not link ${noteId} from ${target.id}: ${String(error)}`);
      });
    } catch (error) {
      this.logger.warn(`related-note lookup failed for ${noteId}: ${String(error)}`);
    }
  }

  private async isDistilled(cwd: string): Promise<boolean> {
    return fileExists(path.join(cwd, MARKER));
  }

  private async markDistilled(cwd: string): Promise<void> {
    try {
      await writeFileAtomic(
        path.join(cwd, MARKER),
        JSON.stringify({ distilledAt: new Date().toISOString() }),
      );
    } catch (error) {
      // A run whose sandbox was already cleaned (deleted run) — nothing to mark.
      this.logger.warn(`could not write distiller marker at ${cwd}: ${String(error)}`);
    }
  }

  /** Resolve a persisted absolute project path to its registry id, or null. */
  private async byPath(projectPath: string | undefined): Promise<string | null> {
    if (!projectPath) return null;
    const all = await this.projects.list().catch((): Project[] => []);
    return all.find((p) => p.path === projectPath)?.id ?? null;
  }

  /** Resolve a free-form project label (id or exact name) to its id, or null. */
  private async byRef(ref: string): Promise<string | null> {
    if (!ref) return null;
    try {
      return (await this.projects.get(ref)).id;
    } catch {
      const all = await this.projects.list().catch((): Project[] => []);
      return all.find((p) => p.name === ref)?.id ?? null;
    }
  }
}
