"use client";

import {
  Container,
  Icon,
  type IconName,
  IconTile,
  Panel,
  Pressable,
  Stack,
  StatusDot,
  Tag,
  Typography,
  stateToneVar,
} from "@zibby/design-system";
import Link from "next/link";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { formatEngine } from "../../../utils/engine";
import { formatCostUsd } from "../../../utils/cost";
import { useAgentsQuery } from "../../agents";
import { useWorkflowsQuery } from "../../workflows";
import { useStageRunLogQuery } from "../queries/useStageRunLogQuery";
import { type FeedStatus, RUN_STATE, type RunView } from "../run";
import {
  BRANCH_TONE,
  LIVE_STAGE_RUN_ID,
  type PendingBranches,
  type StageRunEntry,
  buildPhaseNodes,
  phaseBranches,
} from "../stagePhases";
import { useStageRunLogStream } from "../useRunLogStream";
import { RunStateBadge } from "./RunStateBadge";
import { LogModeToggle } from "./LogModeToggle";
import { RunTranscript } from "./RunTranscript";

export interface WorkflowStageTimelineProps {
  /** The workflow run whose stages to show (its own runId, or a loop's workflow maker ref). */
  workflowRunId: string;
  /** The workflow definition id, for resolving each phase's agent (avatar/name) + loop
   * (retry) metadata. */
  owner: string;
  /** The per-phase stage runs (may be undefined while the run aggregate is loading). */
  stageRuns: RunView["stageRuns"];
  /** The phase currently executing — surfaced as a live row when the run is running. */
  currentStage?: string | null;
  /** Whether the run is still executing (drives the synthetic live stage row + live log). */
  live?: boolean;
  /** Present while the run is retries-parked — feeds the escalated phase's retry block
   * (the design's "vyčerpány pokusy → eskalace → zaparkováno" line). */
  parked?: RunView["parked"];
  /** The live fan-out of a running `parallel` stage (see `pendingBranchesOf`). */
  pendingBranches?: PendingBranches;
}

export enum WorkflowStageTimelineTestId {
  Root = "workflow-stage-timeline",
  ChildRunLink = "workflow-stage-child-link",
  Connector = "workflow-stage-connector",
  RowToggle = "workflow-stage-row-toggle",
  Engine = "workflow-stage-engine",
  /** Suffixed with `<phaseId>-<branchId>`: a parallel stage's branch sub-row. */
  Branch = "workflow-stage-branch",
  BranchLink = "workflow-stage-branch-link",
}

/**
 * One workflow stage's log, mounted only while the row is expanded so a collapsed
 * stage costs nothing. A `live` (still-executing) phase tails over SSE
 * ({@link useStageRunLogStream} — DNA: a log is a live stream, never an interval
 * poll), so the log grows in place; a terminal phase is a one-shot read of state
 * from the contract's `…/stages/:phaseId/logs` endpoint.
 */
function StageLog({
  workflowRunId,
  phaseId,
  live,
}: {
  workflowRunId: string;
  phaseId: string;
  live: boolean;
}) {
  const t = useTranslations("runs");
  return (
    <Panel
      elevated
      header={
        <>
          <Icon name="pulse" size="sm" tone={live ? "run" : undefined} />
          <Typography as="span" type="label" variant="secondary">
            {t("liveLog")}
          </Typography>
        </>
      }
      headerEnd={<LogModeToggle />}
    >
      {live ? (
        <LiveStageLog phaseId={phaseId} workflowRunId={workflowRunId} />
      ) : (
        <TerminalStageLog phaseId={phaseId} workflowRunId={workflowRunId} />
      )}
    </Panel>
  );
}

/** The SSE tail of the phase executing right now — pushed, not polled. */
function LiveStageLog({ workflowRunId, phaseId }: { workflowRunId: string; phaseId: string }) {
  const t = useTranslations("runs");
  const { text: streamed } = useStageRunLogStream(workflowRunId, phaseId);
  const text = streamed.replace(/\n$/, "");
  return text ? (
    <RunTranscript
      live
      maxHeight="viewport"
      scrollKey={text}
      text={text}
      toggleLabel={t("toggleToolOutput")}
    />
  ) : (
    <Typography mono size="2xs" type="note" variant="tertiary">
      {t("liveLog")}…
    </Typography>
  );
}

/** A finished phase's log — immutable state, read once. */
function TerminalStageLog({ workflowRunId, phaseId }: { workflowRunId: string; phaseId: string }) {
  const t = useTranslations("runs");
  const { data, isPending } = useStageRunLogQuery(workflowRunId, phaseId);
  const text = (data?.content ?? "").replace(/\n$/, "");
  if (isPending) {
    return (
      <Typography mono size="2xs" type="note" variant="tertiary">
        {t("liveLog")}…
      </Typography>
    );
  }
  return text ? (
    <RunTranscript
      live={false}
      maxHeight="viewport"
      scrollKey={text}
      text={text}
      toggleLabel={t("toggleToolOutput")}
    />
  ) : (
    <Typography mono size="2xs" type="note" variant="tertiary">
      {t("stageNoLog")}
    </Typography>
  );
}

interface RetryBlockProps {
  attempts: StageRunEntry[];
  maxRetries?: number;
  loopTo?: string;
  escalated: boolean;
}

/**
 * The stage's rework loop, nested under its current node — mirrors the design's
 * `RetryBlock`: one row per exhausted prior attempt ("pokus N/maxRetries" — the
 * fraction omitted when the workflow definition isn't known), each showing its
 * real outcome (a qualify phase's `verdict`, else its terminal `status` — never a
 * fabricated note), and — while the run is parked with retries exhausted at this
 * exact phase — the escalation line.
 */
function RetryBlock({ attempts, maxRetries, loopTo, escalated }: RetryBlockProps) {
  const t = useTranslations("runs");
  return (
    <Container
      style={{
        borderLeft: "2px solid color-mix(in srgb, var(--color-bad) 28%, transparent)",
        marginTop: "0.5rem",
        paddingLeft: "0.75rem",
      }}
    >
      <Stack gap="50">
        {attempts.map((a, i) => (
          <Stack
            align="center"
            direction="row"
            gap="75"
            justify="between"
            key={a.runId || `${a.phaseId}-${i}`}
          >
            <Stack align="center" direction="row" gap="75">
              <Icon name="retry" size="xs" tone="bad" />
              <Typography mono size="2xs" type="note" variant="tertiary">
                {maxRetries != null
                  ? t("stageRetryAttempt", { n: a.attempt, max: maxRetries })
                  : t("stageAttempt", { n: a.attempt })}
              </Typography>
              {loopTo && (
                <Typography mono size="2xs" type="note" variant="tertiary">
                  {t("stageRetryLoopTo", { phase: loopTo })}
                </Typography>
              )}
            </Stack>
            <Stack align="center" direction="row" gap="75">
              {a.externalCostUsd != null && (
                <Typography mono size="2xs" type="note" variant="tertiary">
                  {t("stageExternalCost", { cost: formatCostUsd(a.externalCostUsd) })}
                </Typography>
              )}
              <Typography mono size="2xs" tone="bad" type="note">
                {a.verdict ? t(`verdict.${a.verdict}`) : t(`state.${a.status}`)}
              </Typography>
            </Stack>
          </Stack>
        ))}
        {escalated && (
          <Stack align="center" direction="row" gap="75">
            <Icon name="warn" size="xs" tone="warn" />
            <Typography mono size="2xs" tone="warn" type="note" weight="semibold">
              {t("stageRetryEscalated")}
            </Typography>
          </Stack>
        )}
      </Stack>
    </Container>
  );
}

/**
 * Phase 36: a workflow run's detail surface IS its stage timeline — a VERTICAL
 * timeline, one node per workflow PHASE (not per attempt), connected by a rail whose
 * dot + connector read the phase's state at a glance (matte, glowing/pulsing only on
 * the live phase). Each node shows the phase's agent (avatar + name), state, elapsed
 * cost, its produced hand-off file once done, a nested retry block when it looped, and
 * an expandable log (opened via a labeled control — Law 4: nothing interactive is
 * unlabeled, so the design's bare chevron becomes a real button). Mirrors
 * `LoopDetailPanel`'s iteration timeline so a workflow run is "always answerable"
 * without leaving the task detail.
 */
export function WorkflowStageTimeline({
  workflowRunId,
  owner,
  stageRuns,
  currentStage,
  live = false,
  parked,
  pendingBranches,
}: WorkflowStageTimelineProps) {
  const t = useTranslations("runs");
  const { data: workflows } = useWorkflowsQuery();
  const { data: agents } = useAgentsQuery();

  const workflowDef = useMemo(() => workflows?.find((p) => p.id === owner), [workflows, owner]);
  const phaseById = useMemo(
    () => new Map((workflowDef?.phases ?? []).map((p) => [p.id, p] as const)),
    [workflowDef],
  );
  const agentsById = useMemo(
    () => new Map((agents ?? []).map((a) => [a.id, a] as const)),
    [agents],
  );
  const definedPhaseIds = useMemo(
    () => workflowDef?.phases.map((p) => p.id).filter((id): id is string => !!id),
    [workflowDef],
  );

  const nodes = useMemo(
    () => buildPhaseNodes(stageRuns, currentStage, live, definedPhaseIds),
    [stageRuns, currentStage, live, definedPhaseIds],
  );

  // Which stage's log is expanded (`"${phaseId}#${runId}"`), or null. Single open ⇒
  // at most one stage-log fetch live.
  const [openLog, setOpenLog] = useState<string | null>(null);
  // The live phase opens by default so its log streams without a click; an explicit
  // toggle takes over from there (collapsing it falls back to the live phase again).
  const liveKey = live && currentStage ? `${currentStage}#${LIVE_STAGE_RUN_ID}` : null;
  const openKey = openLog ?? liveKey;

  return (
    <Panel header={t("stageTimeline")} padding="250">
      {nodes.length === 0 ? (
        <Stack gap="100">
          <Typography mono size="xs" type="note" variant="tertiary">
            {t("stageNone")}
          </Typography>
        </Stack>
      ) : (
        <Stack data-testid={WorkflowStageTimelineTestId.Root} gap="0">
          {nodes.map((node, i) => {
            const isLastNode = i === nodes.length - 1;
            const isPlaceholder = node.main === null;
            // A not-yet-reached phase reads as `scheduled`'s matte/idle dot+badge —
            // reusing the shared map (never forking it), just with its own label.
            // A skipped phase (its `when` was false) reads muted, like an unreached one.
            const skipped = node.main?.status === "skipped";
            const displayStatus: FeedStatus =
              node.main && node.main.status !== "skipped" ? node.main.status : "scheduled";
            const meta = RUN_STATE[displayStatus];
            const phaseDef = phaseById.get(node.phaseId);
            const agentId = phaseDef?.agent;
            const agent = agentId ? agentsById.get(agentId) : undefined;
            const glyph: IconName =
              (agent?.glyph as IconName | undefined) ??
              (phaseDef?.type === "tool" || phaseDef?.type === "system"
                ? "gear"
                : phaseDef?.type === "workflow"
                  ? "flow"
                  : "bot");
            const agentName = agent?.name ?? agentId ?? phaseDef?.workflow ?? node.phaseId;
            const running = displayStatus === "running";

            const attempts = node.main ? [...node.priorAttempts, node.main] : node.priorAttempts;
            const costs = attempts.map((a) => a.costUsd).filter((c): c is number => c != null);
            const totalCost = costs.length > 0 ? costs.reduce((a, b) => a + b, 0) : undefined;
            const externalTotal = attempts.reduce((sum, a) => sum + (a.externalCostUsd ?? 0), 0);

            const hasLog = !isPlaceholder;
            const key = node.main ? `${node.phaseId}#${node.main.runId}` : node.phaseId;
            const isOpen = hasLog && openKey === key;
            const logId = `stage-log-${key.replace("#", "-")}`;

            const produced = displayStatus === "done" ? phaseDef?.produces : undefined;

            const branches = phaseBranches(stageRuns, pendingBranches, node.phaseId);
            const escalated = !isPlaceholder && parked?.phaseId === node.phaseId;
            const showRetry = node.priorAttempts.length > 0 || escalated;

            return (
              <Stack direction="row" gap="150" key={node.phaseId}>
                <Stack align="center" direction="col" gap="0">
                  <StatusDot pulse={meta.pulse} size="150" tone={meta.dot} />
                  {!isLastNode && (
                    <Container
                      aria-hidden="true"
                      data-testid={WorkflowStageTimelineTestId.Connector}
                      style={{
                        background:
                          displayStatus === "done" ? stateToneVar.done : "var(--color-border)",
                        flexGrow: 1,
                        marginTop: "0.375rem",
                        minHeight: "1rem",
                        width: "1.5px",
                      }}
                    />
                  )}
                </Stack>

                <Container grow minW0 style={{ paddingBottom: isLastNode ? "0" : "1.5rem" }}>
                  <Stack gap="100">
                    {(() => {
                      const header = (
                        <Stack align="center" direction="row" gap="100" justify="between">
                          <Container grow minW0>
                            <Stack align="center" direction="row" gap="100">
                              <IconTile
                                glyph={glyph}
                                size="sm"
                                src={agent?.avatar}
                                style={
                                  running
                                    ? { boxShadow: `0 0 0 1px ${stateToneVar.working}` }
                                    : undefined
                                }
                                tone="neutral"
                              />
                              <Typography mono truncate size="sm" type="note" weight="semibold">
                                {agentName}
                              </Typography>
                            </Stack>
                          </Container>
                          <Stack align="center" direction="row" gap="100" shrink={false}>
                            {node.main?.engine && (
                              <Typography
                                mono
                                data-testid={WorkflowStageTimelineTestId.Engine}
                                size="2xs"
                                type="note"
                                variant="tertiary"
                              >
                                {formatEngine(node.main.engine, node.main.engineModel)}
                              </Typography>
                            )}
                            {totalCost != null && (
                              <Typography mono size="2xs" type="note" variant="tertiary">
                                {formatCostUsd(totalCost)}
                              </Typography>
                            )}
                            {externalTotal > 0 && (
                              <Typography mono size="2xs" type="note" variant="tertiary">
                                {t("stageExternalCost", { cost: formatCostUsd(externalTotal) })}
                              </Typography>
                            )}
                            {node.main?.verdict && (
                              <Tag
                                data-testid={`stage-verdict-${node.main.verdict}`}
                                size="sm"
                                tone={node.main.verdict === "pass" ? "ok" : "warn"}
                              >
                                {t(`verdict.${node.main.verdict}`)}
                              </Tag>
                            )}
                            <RunStateBadge
                              canonTitle={isPlaceholder || skipped ? undefined : displayStatus}
                              label={
                                skipped
                                  ? t("state.skipped")
                                  : isPlaceholder
                                    ? t("stageWaitingLabel")
                                    : t(`state.${displayStatus}`)
                              }
                              status={displayStatus}
                            />
                            {hasLog && (
                              <Container
                                style={{
                                  display: "inline-flex",
                                  transition: "transform 150ms",
                                  transform: isOpen ? "rotate(90deg)" : undefined,
                                }}
                              >
                                <Icon name="chevron" size="xs" tone="faint" />
                              </Container>
                            )}
                          </Stack>
                        </Stack>
                      );
                      // The whole phase-row header is the accordion toggle — Law 4: it's a
                      // labeled button (aria-label/expanded/controls) with a focus-visible
                      // ring, so the log opens on a click or keyboard Enter anywhere on the
                      // row. A placeholder phase has no log, so it stays a plain, inert row.
                      return hasLog ? (
                        <Pressable
                          aria-controls={logId}
                          aria-expanded={isOpen}
                          aria-label={t("togglePhaseLog")}
                          data-testid={WorkflowStageTimelineTestId.RowToggle}
                          onClick={() => setOpenLog(isOpen ? "" : key)}
                          style={{ display: "block", width: "100%" }}
                        >
                          {header}
                        </Pressable>
                      ) : (
                        header
                      );
                    })()}

                    {produced && (
                      <Stack align="center" direction="row" gap="75">
                        <Icon name="file" size="xs" tone="ok" />
                        <Typography mono size="2xs" tone="ok" type="note">
                          {produced}
                        </Typography>
                      </Stack>
                    )}

                    {node.main?.childRunId && (
                      <Link
                        data-testid={WorkflowStageTimelineTestId.ChildRunLink}
                        href={`/activity/runs/${encodeURIComponent(node.main.childRunId)}` as Route}
                      >
                        <Typography mono size="2xs" type="note" variant="secondary">
                          {t("childRunLink")}
                        </Typography>
                      </Link>
                    )}

                    {branches.length > 0 && (
                      <Container
                        style={{
                          borderLeft: "2px solid var(--color-border)",
                          marginLeft: "0.5rem",
                          paddingLeft: "0.75rem",
                        }}
                      >
                        <Stack gap="50">
                          {branches.map((b) => (
                            <Stack
                              align="center"
                              data-testid={`${WorkflowStageTimelineTestId.Branch}-${node.phaseId}-${b.id}`}
                              direction="row"
                              gap="100"
                              justify="between"
                              key={b.id}
                            >
                              <Stack align="center" direction="row" gap="75">
                                <StatusDot size="100" tone={BRANCH_TONE[b.status]} />
                                <Typography mono size="2xs" type="note" weight="semibold">
                                  {b.id}
                                </Typography>
                                <Typography mono size="2xs" type="note" variant="tertiary">
                                  {b.workflow}
                                </Typography>
                              </Stack>
                              <Stack align="center" direction="row" gap="100">
                                {b.costUsd != null && (
                                  <Typography mono size="2xs" type="note" variant="tertiary">
                                    {formatCostUsd(b.costUsd)}
                                  </Typography>
                                )}
                                <Typography mono size="2xs" type="note" variant="secondary">
                                  {t(`branchState.${b.status}`)}
                                </Typography>
                                {b.childRunId && (
                                  <Link
                                    aria-label={t("branchLink", { id: b.id })}
                                    data-testid={WorkflowStageTimelineTestId.BranchLink}
                                    href={
                                      `/activity/runs/${encodeURIComponent(b.childRunId)}` as Route
                                    }
                                  >
                                    <Typography mono size="2xs" type="note" variant="secondary">
                                      {t("childRunLink")}
                                    </Typography>
                                  </Link>
                                )}
                              </Stack>
                            </Stack>
                          ))}
                        </Stack>
                      </Container>
                    )}

                    {isPlaceholder && (
                      <Typography mono size="2xs" type="note" variant="tertiary">
                        {t("stageWaitingBody")}
                      </Typography>
                    )}

                    {showRetry && (
                      <RetryBlock
                        attempts={node.priorAttempts}
                        escalated={escalated}
                        loopTo={phaseDef?.loop?.to}
                        maxRetries={phaseDef?.loop?.maxRetries}
                      />
                    )}

                    {isOpen && node.main && (
                      <Container id={logId}>
                        <StageLog
                          live={node.main.status === "running"}
                          phaseId={node.phaseId}
                          workflowRunId={workflowRunId}
                        />
                      </Container>
                    )}
                  </Stack>
                </Container>
              </Stack>
            );
          })}
        </Stack>
      )}
    </Panel>
  );
}
