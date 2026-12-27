import type { Goal, GoalDecision, GoalInstance, GoalTimelineEvent } from "@zibby/contracts";
import { summaryBody } from "../agents/agent-run-summary";
import { handoffBullets } from "../memory/project-lessons";
import { dataEnvelope } from "../shared/text/compose-prompt";
import type { GoalTaskFact } from "./goal-facts";

export const GOAL_BRIEF_FILE = "goal-brief.md";

const ATTEMPTS_MAX = 8;
const ATTEMPT_CHARS = 600;
const FINDINGS_MAX = 10;
const FINDING_CHARS = 1_000;
/** Of a finding, what the first line may take, so the bullets still fit. */
const FINDING_HEAD_CHARS = 400;

export interface GoalBriefInput {
  goal: Pick<Goal, "name" | "outcome" | "predicate">;
  instance: Pick<GoalInstance, "steps" | "waitingOn">;
  stepId?: string;
  attempts: GoalTaskFact[];
  /** `finding` events of earlier cycles, oldest first. */
  findings: GoalTimelineEvent[];
  /** Pending decisions of this instance. */
  decisions: GoalDecision[];
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A heading and its lines as one data envelope, or "none". `maxChars` holds the full section. */
function section(heading: string, lines: string[], maxChars: number): string {
  const body = lines.length
    ? dataEnvelope({ label: heading, text: lines.join("\n"), maxChars })
    : "none";
  return `## ${heading}\n\n${body}`;
}

/**
 * The goal's state for a run it starts, as an attached file. Only what the operator wrote
 * (name, outcome, predicate) is bare; the rest came from models and runs, so it is data.
 */
export function buildGoalBrief(input: GoalBriefInput): string {
  const { goal, instance, stepId } = input;
  const steps = instance.steps ?? [];
  const mine = steps.find((s) => s.id === stepId);
  const stepLines = [
    // First, so a long plan cut at the tail still says which step this is.
    ...(mine ? [`Your step: ${oneLine(mine.title)}`] : []),
    ...steps.map(
      (s) => `- [${s.status}] ${oneLine(s.title)}${s.id === stepId ? " <- your step" : ""}`,
    ),
  ];
  const attempts = input.attempts.slice(-ATTEMPTS_MAX).map((t) => {
    const said = oneLine((t.state === "failed" ? t.error : t.summary) ?? t.reason ?? "");
    return `- ${t.id} [${t.state}]${said ? ` ${said.slice(0, ATTEMPT_CHARS)}` : ""}`;
  });
  const open = [
    ...(instance.waitingOn ?? []).map((w) => `- waiting on ${w.kind}: ${oneLine(w.ref)}`),
    ...steps
      .filter((s) => s.status === "blocked")
      .map((s) => `- blocked: ${oneLine(s.title)}${s.note ? ` (${oneLine(s.note)})` : ""}`),
    ...input.decisions.flatMap((d) =>
      d.candidates.map((c) => `- to be decided: ${oneLine(c.title)}`),
    ),
  ];
  return [
    "This is the state of the goal when the task started; the task text says what to do.",
    `# Goal: ${oneLine(goal.name)}`,
    `## Wanted outcome\n\n${goal.outcome}${goal.predicate ? `\n\nDone when: ${goal.predicate}` : ""}`,
    section("Steps", stepLines, 8_000),
    section("Earlier attempts", attempts, 6_000),
    section(
      "Findings from earlier cycles",
      input.findings.slice(-FINDINGS_MAX).map((f) => `- ${f.text}`),
      11_000,
    ),
    section("Open decisions", open, 4_000),
    "End your summary with what you decided, learned and left open, it is recorded on the goal.",
    "",
  ].join("\n\n");
}

/** One finding, at most 1,000 characters. `summaryMd` = the run's summary.md, when readable. */
export function findingText(task: GoalTaskFact, summaryMd: string | null): string {
  const summary = summaryBody(summaryMd ?? "");
  const bullets = ["Decided", "Learned", "Open"].flatMap((label) => {
    const found = handoffBullets(summary, label).map(oneLine);
    return found.length ? [`${label}: ${found.join("; ")}`] : [];
  });
  const head =
    task.state === "failed"
      ? `Failed: ${oneLine(task.error ?? "no reason given")}`
      : task.summaryUsable === false
        ? `Done${bullets.length ? "." : ", but finished without a usable result."}`
        : `Done: ${oneLine(task.summary ?? "")}`;
  return [head.slice(0, FINDING_HEAD_CHARS), ...bullets].join("\n").slice(0, FINDING_CHARS);
}
