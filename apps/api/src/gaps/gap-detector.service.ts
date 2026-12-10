import { Injectable } from "@nestjs/common";
import { GOAL_PRESETS, PROPOSAL_TEXT_MAX, type ProposalGoalDraft } from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { VaultService } from "../memory/vault.service";
import { ProposalsService } from "../proposals/proposals.service";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";

/** Minimum repeats of a normalised task summary to qualify as an automation gap. */
const MIN_OCCURRENCES = 3;

/** Max gaps written to the automation-gaps vault note. */
const MAX_GAPS = 10;

/** Days of activity scanned for recurring manual work. */
const WINDOW_DAYS = 30;

/** The vault note recurring-gap suggestions are written to (read by the briefing). */
const NOTE_ID = "automation-gaps";

/**
 * Recurring manual work that is really an ongoing, measurable outcome ("keep CI green") is
 * proposed as a goal, not an automation (docs/api/proposals.md). Keyword → `GOAL_PRESETS` id;
 * first match wins. Everything else stays a fixed trigger→action automation.
 * ponytail: keyword table, upgrade to a model classification if it misfires.
 */
const GOAL_SIGNALS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\b(fix|repair)\b.*\bci\b|\bci\b.*\b(red|fail)|\bpipeline\b.*\b(red|fail|broken)/i,
    "ci-stays-green",
  ],
  [/security|\bcve\b|vulnerab|zranitelnost|bezpečnost/i, "security-patches-in-7-days"],
  [
    /(update|upgrade|bump)\b.*\b(dependenc|packages|deps)|aktualizace.*(závislost|balíč)/i,
    "app-is-up-to-date",
  ],
  [/address review comments|\brebase\b|merge[- ]ready/i, "my-prs-merge-ready"],
  [/remind.*review|review.*remind|forgotten pr/i, "no-forgotten-prs"],
];

/** The goal a recurring-task sample maps to, or undefined → an automation proposal. Pure. */
export function goalDraftFor(sample: string): ProposalGoalDraft | undefined {
  const id = GOAL_SIGNALS.find(([re]) => re.test(sample))?.[1];
  const preset = GOAL_PRESETS.find((p) => p.id === id);
  if (!preset) return undefined;
  return {
    presetId: preset.id,
    name: preset.name,
    outcome: preset.outcome,
    ...(preset.predicate ? { predicate: preset.predicate } : {}),
  };
}

export interface AutomationGap {
  /** The normalised summary the recurring tasks share. */
  pattern: string;
  /** A representative original summary (first seen). */
  sample: string;
  count: number;
  /** The most recent task of the group — the approve dialog prefills from it. */
  taskId?: string;
}

export interface GapDetectResult {
  gaps: AutomationGap[];
  /** The lines written to the note — dismissed proposals dropped, edited ones reworded. */
  suggestions: string[];
}

export interface GapDetectOptions {
  /** The automation that fired this run (provenance) — omitted for an unattributed run. */
  automationId?: string;
}

/**
 * The GapDetector (M5, north-star "detects gaps... proposes automation rules").
 * Scans the past {@link WINDOW_DAYS} of `task-created` activity for recurring
 * manual work — tasks the operator (or a channel) keeps creating by hand — groups
 * them by a normalised summary, and drafts "I noticed X — automate it?" suggestions
 * into `vault/automation-gaps.md` for the morning briefing to surface.
 *
 * Deterministic — no LLM call. *Proposes ≠ acts*: it only writes a vault note; it
 * never creates an automation. Reading only + an idempotent vault overwrite.
 *
 * TODO 14: each gap is also upserted as a structured `gap-detect` proposal (key =
 * the normalized pattern); the note skips proposals the operator dismissed and
 * writes edited ones in the operator's wording.
 */
@Injectable()
export class GapDetectorService {
  private readonly log: ScopedLogger;

  constructor(
    private readonly activity: ActivityLogService,
    private readonly vault: VaultService,
    logger: LoggerService,
    private readonly proposals: ProposalsService,
  ) {
    this.log = logger.child(GapDetectorService.name);
  }

  /** Scan recurring task creation → draft automation-gap suggestions in the vault. */
  async detect(now: Date = new Date(), opts: GapDetectOptions = {}): Promise<GapDetectResult> {
    const since = new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const entries = await this.activity.readRange(since, now).catch(() => []);

    const tally = new Map<string, AutomationGap>();
    for (const entry of entries) {
      // Only hand-made tasks are a gap — an automation, channel, autopilot or inbox
      // flow (review, address comments, rebase…) already runs without the operator.
      if (entry.kind !== "task-created" || entry.refs.manual !== true) continue;
      const key = normalize(entry.summary);
      if (!key) continue;
      const taskId = entry.refs.taskId;
      const existing = tally.get(key);
      if (existing) {
        existing.count += 1;
        if (taskId) existing.taskId = taskId;
      } else {
        tally.set(key, { pattern: key, sample: entry.summary.trim(), count: 1, taskId });
      }
    }

    const gaps = [...tally.values()]
      .filter((g) => g.count >= MIN_OCCURRENCES)
      .sort((a, b) => b.count - a.count)
      .slice(0, MAX_GAPS);
    const provenance = {
      ...(opts.automationId ? { automationId: opts.automationId } : {}),
      noteId: NOTE_ID,
    };
    const suggestions: string[] = [];
    for (const g of gaps) {
      const sample = g.sample
        .replace(/^task created:\s*/i, "")
        .trim()
        .slice(0, PROPOSAL_TEXT_MAX);
      const goal = goalDraftFor(g.sample);
      const [line] = await this.proposals.syncNoteLines(
        "gap-detect",
        [
          {
            key: g.pattern,
            text: toSuggestion(g, goal),
            occurrences: g.count,
            kind: goal ? "goal" : "automation",
            goal,
          },
        ],
        {
          minOccurrences: MIN_OCCURRENCES,
          provenance: {
            ...provenance,
            ...(g.taskId ? { taskId: g.taskId } : {}),
            ...(sample ? { sample } : {}),
          },
          now,
        },
      );
      if (line !== undefined) suggestions.push(line);
    }
    await this.proposals
      .expireUnseen(
        "gap-detect",
        gaps.map((g) => g.pattern),
        now,
      )
      .catch((err: unknown) => {
        this.log.warn("failed to expire stale gap proposals", {
          error: err instanceof Error ? err.message : String(err),
        });
      });

    // Rewrite whenever gaps exist — even if every one was dismissed — so a
    // dismissed line leaves the note on this run.
    if (gaps.length > 0) {
      await this.writeGaps(suggestions, now).catch((err) => {
        this.log.warn("failed to write automation gaps to vault", {
          error: (err as Error).message,
        });
      });
    } else {
      // Nothing qualifies any more, but the note may still carry dismissed lines.
      const existing = await this.readGaps();
      const kept = await this.proposals.withoutDismissed("gap-detect", existing);
      if (kept.length !== existing.length) {
        await this.writeGaps(kept, now).catch((err) => {
          this.log.warn("failed to write automation gaps to vault", {
            error: (err as Error).message,
          });
        });
      }
    }
    this.log.info("gap detection complete", { scanned: entries.length, gaps: gaps.length });
    return { gaps, suggestions };
  }

  /** Read the latest gap suggestions from the vault note (for the briefing). */
  async readGaps(): Promise<string[]> {
    try {
      const note = await this.vault.note(NOTE_ID);
      return parseGapsFromNote(note.body ?? "");
    } catch {
      return [];
    }
  }

  private async writeGaps(suggestions: string[], now: Date): Promise<void> {
    const date = now.toISOString().slice(0, 10);
    const body = [
      `*Updated: ${date}*`,
      "",
      "Recurring manual work that could become an automation:",
      "",
      ...suggestions.map((s) => `- [ ] ${s}`),
      "",
      "_Approve a line to turn the recurring task into an automation._",
    ].join("\n");
    try {
      await this.vault.updateNote(NOTE_ID, { body });
    } catch {
      await this.vault.createNote({
        id: NOTE_ID,
        title: "Automation Gaps",
        tier: "knowledge",
        body,
      });
    }
  }
}

/** Lowercase, strip punctuation to spaces, collapse whitespace, cap length for grouping. */
function normalize(summary: string): string {
  return summary
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function toSuggestion(gap: AutomationGap, goal?: ProposalGoalDraft): string {
  if (goal) {
    return `You created ${gap.count} similar tasks ("${gap.sample}") in the past ${WINDOW_DAYS} days — make it a goal: "${goal.name}"?`;
  }
  return `You created ${gap.count} similar tasks ("${gap.sample}") in the past ${WINDOW_DAYS} days — automate it?`;
}

/** Extract the `- [ ] …` / `- [x] …` bullet lines from the gaps note body. */
function parseGapsFromNote(body: string): string[] {
  return body
    .split("\n")
    .filter((l) => l.startsWith("- [ ] ") || l.startsWith("- [x] "))
    .map((l) => l.replace(/^- \[.\] /, "").trim())
    .filter(Boolean);
}
