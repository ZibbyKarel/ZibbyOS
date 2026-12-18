"use client";

import type {
  ChatContextUsage,
  ChatMessage,
  ChatToolEvent,
  Limits,
  StageRun,
} from "@zibby/contracts";
import {
  Button,
  Chip,
  LimitBar,
  Row,
  Stack,
  Typography,
  ZibbySessionContext,
  ZibbySessionPanel,
  ZibbySessionSection,
  ZibbySubagentGroup,
  ZibbySubagentRow,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { formatResetIn } from "../../../components/layout/LimitsRings/formatResetIn";
import { useNow } from "../../../hooks/useNow";
import { useLimitsQuery } from "../../limits/queries";
import { RUN_STATE, type RunView, runTitle } from "../../runs/run";
import { useWorkflowRunsByIdQuery, useWorkflowsQuery } from "../../workflows";
import { formatElapsed } from "../conversations/elapsed";
import { type SessionArtifact, sessionSubagents } from "../sessionArtifacts";
import { PinnedWidgetCard, runTone } from "../widgets/PinnedWidgetCard";

export enum ZibbySessionTestId {
  Compact = "zibby-session-compact",
  Limits = "zibby-session-limits",
  LimitHit = "zibby-session-limit-hit",
}

/** Over this fill the context footer turns amber and offers "Compact". */
export const CONTEXT_WARN_FILL = 0.8;

/**
 * The newest context fill of the conversation: the last assistant message with `usage`. A
 * `/compact` / `/clear` divider after it means the number is stale — then nothing is shown
 * until the next turn reports again.
 */
export function latestContextUsage(messages: ChatMessage[]): ChatContextUsage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m) continue;
    if (m.divider && m.divider.kind !== "engine-switch") return null;
    if (m.role === "assistant" && m.usage) return m.usage;
  }
  return null;
}

/**
 * The last turn ended on a usage limit (its error line is still the newest message) and the
 * limit is plausibly still active: before its `resetsAt`, or — without one — while the 5h
 * window reads full.
 */
function limitStillHit(messages: ChatMessage[], limits: Limits, now: number): boolean {
  const last = messages.at(-1);
  if (last?.errorKind !== "limit") return false;
  return last.resetsAt ? Date.parse(last.resetsAt) > now : limits.rolling.usedPct >= 100;
}

/** `128000` → `128k` (rounded to whole thousands; small values stay exact). */
export function formatTokens(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

export interface ZibbySessionProps {
  /** The pinned list (already filtered: decided approvals out, web only in the desktop app). */
  artifacts: SessionArtifact[];
  messages: ChatMessage[];
  liveToolEvents: ChatToolEvent[];
  onOpenArtifact: (artifact: SessionArtifact) => void;
  onOpenRun: (runRef: string) => void;
  /** The run open in the detail (highlights its rows). */
  activeRunRef?: string | null;
  onHide: () => void;
  usage: ChatContextUsage | null;
  /** Runs `/compact`; omitted = no button (the engine does not offer it). */
  onCompact?: () => void;
  compactDisabled?: boolean;
  /** The Claude subagent (call id) whose log the thread shows (highlights its row). */
  activeSubagent?: string | null;
  /** Opens a Claude subagent's log in the thread; omitted = static rows. */
  onSelectSubagent?: (callId: string) => void;
}

/**
 * The session panel ("Relace") content: subagents (the runs dispatched in this session + Claude
 * `Agent`/`Task` calls), the pinned narrow cards and the context fill. Honest data only — no
 * per-subagent context, no context categories (nothing reports them).
 */
export function ZibbySession({
  artifacts,
  messages,
  liveToolEvents,
  onOpenArtifact,
  onOpenRun,
  activeRunRef = null,
  onHide,
  usage,
  onCompact,
  compactDisabled = false,
  activeSubagent = null,
  onSelectSubagent,
}: ZibbySessionProps) {
  const t = useTranslations("zibby.session");
  const runRefs = artifacts.filter((a) => a.kind === "run").map((a) => a.id);
  const runs = useWorkflowRunsByIdQuery(runRefs);
  // Workflow definitions give a run its real phase list (the total N and the queued phases);
  // `stageRuns` alone only holds the phases dispatched so far.
  const { data: workflows } = useWorkflowsQuery();
  const calls = sessionSubagents(messages, liveToolEvents);
  const loaded = runs.flatMap((r) => (r.data ? [r.data] : []));
  const liveRuns = loaded.filter((r) => RUN_STATE[r.status].pulse).length;
  const liveCalls = calls.filter((c) => c.status === "started").length;
  const agentCount = runRefs.length + calls.length;
  const running = liveRuns + liveCalls;
  const anyLive = running > 0;
  // A run still loading (or failed to load) is unknown, never reported as done.
  const unknown = runs.some((r) => !r.data);
  const now = useNow(anyLive ? 1000 : 60_000);

  const limits = useLimitsQuery().data;

  const fill = usage ? usage.contextTokens / usage.contextWindow : 0;
  const warn = fill > CONTEXT_WARN_FILL;

  const summary = [
    agentCount > 0 ? t("agents", { count: agentCount }) : null,
    artifacts.length > 0 ? t("pinnedCount", { count: artifacts.length }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <ZibbySessionPanel
      footer={
        usage || limits ? (
          <Stack gap="150">
            {limits && (
              <SessionLimits hit={limitStillHit(messages, limits, now)} limits={limits} now={now} />
            )}
            {usage && (
              <ZibbySessionContext
                action={
                  warn && onCompact ? (
                    <Button
                      data-testid={ZibbySessionTestId.Compact}
                      disabled={compactDisabled}
                      intent="secondary"
                      onClick={onCompact}
                      size="sm"
                    >
                      {t("compact")}
                    </Button>
                  ) : undefined
                }
                caption={t("context")}
                detail={t("contextDetail", {
                  window: formatTokens(usage.contextWindow),
                  percent: Math.round(fill * 100),
                })}
                fill={fill}
                label={t("contextLabel")}
                value={formatTokens(usage.contextTokens)}
                warn={warn}
              />
            )}
          </Stack>
        ) : undefined
      }
      hideLabel={t("hide")}
      label={t("label")}
      onHide={onHide}
      summary={summary || undefined}
      title={t("title")}
    >
      {agentCount > 0 && (
        <ZibbySessionSection
          count={
            anyLive
              ? t("running", { count: running })
              : unknown
                ? undefined
                : t("done", { count: agentCount })
          }
          defaultCollapsed={!anyLive && !unknown}
          id="agents"
          // Remount when everything finishes, so the section folds to its one-line summary.
          key={anyLive ? "live" : unknown ? "unknown" : "idle"}
          label={t("agentsSection")}
        >
          {runRefs.map((ref, i) => {
            const run = runs[i]?.data;
            return run ? (
              <RunGroup
                activeRunRef={activeRunRef}
                key={ref}
                now={now}
                onOpenRun={onOpenRun}
                phases={
                  run.kind === "workflow"
                    ? workflows
                        ?.find((w) => w.id === run.owner)
                        ?.phases.flatMap((ph) => (ph.id ? [ph.id] : []))
                    : undefined
                }
                run={run}
              />
            ) : null;
          })}
          {calls.length > 0 && (
            <ZibbySubagentGroup>
              {calls.map((c) => {
                const { callId } = c;
                return (
                  <ZibbySubagentRow
                    active={callId !== undefined && callId === activeSubagent}
                    dim={c.status !== "started"}
                    key={c.key}
                    live={c.status === "started"}
                    name={c.label}
                    // Only a call with an id has a log to open (old transcripts stay static).
                    onSelect={
                      callId && onSelectSubagent ? () => onSelectSubagent(callId) : undefined
                    }
                    selectLabel={t("openSubagent", { name: c.label })}
                    tone={c.status === "started" ? "working" : c.status === "ok" ? "done" : "error"}
                  />
                );
              })}
            </ZibbySubagentGroup>
          )}
        </ZibbySessionSection>
      )}
      {artifacts.length > 0 && (
        <ZibbySessionSection
          count={artifacts.length}
          hint={artifacts.length > 1 ? `⌘1–${Math.min(9, artifacts.length)}` : "⌘1"}
          id="pinned"
          label={t("pinnedSection")}
        >
          {artifacts.map((a) => (
            <PinnedWidgetCard artifact={a} key={a.key} onOpen={() => onOpenArtifact(a)} />
          ))}
        </ZibbySessionSection>
      )}
    </ZibbySessionPanel>
  );
}

/**
 * The 5h + weekly usage windows, compact, with the nearest reset; marked stale when aging and
 * flagged "limit reached" while the last turn ended on a usage limit.
 */
function SessionLimits({ limits, now, hit }: { limits: Limits; now: number; hit: boolean }) {
  const t = useTranslations("zibby.session");
  const tl = useTranslations("limits");
  const reset = formatResetIn(limits.rolling.resetsAt, now);
  return (
    <Stack aria-label={t("limitsLabel")} data-testid={ZibbySessionTestId.Limits} gap="50">
      {hit && (
        <Row>
          <Chip dot data-testid={ZibbySessionTestId.LimitHit} tone="error">
            {t("limitHit")}
          </Chip>
        </Row>
      )}
      <LimitBar label={tl("rollingShort")} max={100} value={limits.rolling.usedPct} />
      <LimitBar label={tl("weeklyShort")} max={100} value={limits.weekly.usedPct} />
      {(reset || limits.stale) && (
        <Typography type="labelSm" variant="secondary">
          {[
            reset ? t("limitsReset", { time: reset }) : null,
            limits.stale ? t("limitsStale") : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Typography>
      )}
    </Stack>
  );
}

const LIVE_STAGE = new Set<StageRun["status"]>(["running", "awaiting-approval", "paused-limit"]);

/** `m:ss` from `start` to `end`, or to `now` while live; a settled span without an end is unknown. */
function elapsed(
  start: string | undefined,
  end: string | undefined,
  live: boolean,
  now: number,
): string {
  if (!start) return "—";
  if (end) return formatElapsed(start, new Date(end));
  return live ? formatElapsed(start, new Date(now)) : "—";
}

/** One run as a subagent group: its stages (latest attempt per phase), finished ones folded. */
function RunGroup({
  run,
  now,
  onOpenRun,
  activeRunRef,
  phases,
}: {
  run: RunView;
  /** The workflow definition's phase ids, in order, when known. */
  phases?: string[];
  now: number;
  onOpenRun: (runRef: string) => void;
  activeRunRef: string | null;
}) {
  const t = useTranslations("zibby.session");
  const title = runTitle(run);
  const open = () => onOpenRun(run.runId);
  const active = activeRunRef === run.runId;
  const live = RUN_STATE[run.status].pulse;
  // Latest attempt per phase (a loop re-runs a phase), in first-dispatch order.
  const byPhase = new Map<string, StageRun>();
  for (const s of run.stageRuns ?? []) byPhase.set(s.phaseId, s);
  const stages = [...byPhase.values()];
  const runElapsed = elapsed(
    run.startedAt,
    live ? undefined : (run.taskOutcomeFinishedAt ?? stages.at(-1)?.finishedAt),
    live,
    now,
  );

  if (stages.length === 0) {
    // An agent run: one row, no group header.
    return (
      <ZibbySubagentGroup>
        <ZibbySubagentRow
          active={active}
          elapsed={runElapsed}
          live={live}
          meta={run.engineModel}
          name={title}
          onSelect={open}
          selectLabel={t("openRun", { title })}
          tone={runTone(run.status)}
        />
      </ZibbySubagentGroup>
    );
  }

  const finished = stages.filter((s) => s.status === "done" || s.status === "skipped");
  const rest = stages.filter((s) => !finished.includes(s));
  // Phases of the definition not dispatched yet — only while the run can still reach them.
  const queued = live ? (phases ?? []).filter((id) => !byPhase.has(id)) : [];
  const liveStage = stages.find((s) => LIVE_STAGE.has(s.status));
  const index = liveStage && phases ? phases.indexOf(liveStage.phaseId) : -1;
  return (
    <ZibbySubagentGroup
      elapsed={runElapsed}
      icon="run"
      live={live}
      meta={
        phases && index >= 0 ? t("phase", { index: index + 1, total: phases.length }) : undefined
      }
      title={title}
      tone={runTone(run.status)}
    >
      {finished.length > 0 && (
        <ZibbySubagentRow
          dim
          active={active}
          elapsed={elapsed(finished[0]?.startedAt, finished.at(-1)?.finishedAt, false, now)}
          meta={t("finished", { count: finished.length })}
          name={`✓ ${finished.map((s) => s.phaseId).join(", ")}`}
          onSelect={open}
          selectLabel={t("openRun", { title })}
          tone="done"
        />
      )}
      {rest.map((s) => (
        <ZibbySubagentRow
          active={active}
          elapsed={elapsed(s.startedAt, s.finishedAt, LIVE_STAGE.has(s.status), now)}
          key={s.phaseId}
          live={LIVE_STAGE.has(s.status)}
          meta={s.engineModel}
          name={s.phaseId}
          onSelect={open}
          selectLabel={t("openRun", { title })}
          tone={runTone(s.status === "skipped" ? "done" : s.status)}
        />
      ))}
      {queued.length > 0 && (
        <ZibbySubagentRow dim elapsed="—" meta={t("queued")} name={queued.join(", ")} tone="idle" />
      )}
    </ZibbySubagentGroup>
  );
}
