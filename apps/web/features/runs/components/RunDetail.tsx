"use client";

import {
  Card,
  Container,
  Divider,
  RailSplit,
  Row,
  Stack,
  StatusDot,
  Surface,
  Tab,
  TabList,
  Tabs,
  ToggleField,
  Typography,
  ZibbyIconButton,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { isRemoteMode } from "../../../state/desktopTarget";
import { useApprovalsQuery } from "../../approvals";
import { runChatAbout } from "../../chat/chatAbout";
import { ChatAboutButton } from "../../chat/components/ChatAboutButton";
import { useNewTask } from "../../tasks";
import { useWorkflowsQuery } from "../../workflows";
import { useOpenTaskRunFolderMutation } from "../mutations";
import { useStageRunLogQuery } from "../queries/useStageRunLogQuery";
import { type RunView, approvalForRun } from "../run";
import { pickRunBanner } from "../runBanner";
import {
  MODE_TONE,
  buildLiveFeed,
  buildRunMetrics,
  buildStageRail,
  buildStageRailWithChildren,
  deriveRunMode,
  pickSelectedRow,
} from "../runDetailModel";
import { useChildRuns } from "../useChildRuns";
import { useFollowTail } from "../useFollowTail";
import { useLogMode } from "../useLogMode";
import { useRunLogStream, useStageRunLogStream } from "../useRunLogStream";
import { useRunActions } from "../useRunActions";
import { useRunArtifacts } from "../useRunArtifacts";
import { HandoverRunDialog } from "./HandoverRunDialog";
import { RunArtifactInfo } from "./RunArtifactInfo";
import { RunBlockedBy } from "./RunBlockedBy";
import { RunComposer } from "./RunComposer";
import { RunDetailActions } from "./RunDetailActions";
import { RunDetailHeader } from "./RunDetailHeader";
import { OperatorTodosPanel } from "./OperatorTodosPanel";
import {
  LimitPausedPanel,
  RunApprovalBanner,
  RunErrorBanner,
  RunParkedBanner,
  RunQuestionBanner,
  RunStuckBanner,
} from "./RunFeedBanners";
import { RunInputView } from "./RunInputView";
import { RunLiveFeed } from "./RunLiveFeed";
import { RunOutputView, continueFromRun, useContinueTaskContext } from "./RunOutputView";
import { RunReviewPasses } from "./RunReviewPasses";
import { RunStageRail } from "./RunStageRail";

export enum RunDetailTestId {
  Root = "run-detail",
  ViewSwitch = "run-detail-view-switch",
  ViewMeta = "run-detail-view-meta",
  BannerSlot = "run-detail-banner-slot",
  /** Phone: the run's primary actions pinned to the bottom of the page. */
  PhoneActionBar = "run-detail-phone-action-bar",
  /** The LIVE tab's positioning frame: the Focus-mode switch (and overlays) sit inside it. */
  LiveViewport = "run-detail-live-viewport",
  /** Sticky top holder of the Focus-mode switch, inside `LiveViewport`. */
  FocusBar = "run-detail-focus-bar",
  JumpBar = "run-detail-jump-bar",
  JumpToEnd = "run-detail-jump-to-end",
  FocusToggle = "run-detail-focus-toggle",
}

export interface RunDetailProps {
  run: RunView;
  /** Hosted in a detail sheet (the Bridge): compact header, stacked rail — same content as the page. */
  embedded?: boolean;
  /** Opens the approval's detail sheet from its card. */
  onOpenApproval?: (approvalId: string) => void;
  /** Bridge sheet: open the run's PR / source issue in place. */
  onOpenPr?: (url: string) => void;
  onOpenIssue?: (projectId: string, itemId: string) => void;
  /** Controlled view: the host renders the LIVE / INPUT / OUTPUT tabs itself (the task page). */
  view?: RunDetailView;
  onViewChange?: (view: RunDetailView) => void;
}

export type RunDetailView = "live" | "input" | "output";
type View = RunDetailView;

/**
 * The run's mode-dependent action buttons + ··· menu, self-wired (mode, mutations, current
 * stage). `RunDetail` renders them in its header; a detail sheet passes them to its `actions`.
 */
export function RunHeaderActions({
  run,
  part = "all",
}: {
  run: RunView;
  /** `primary`: Chat + mode buttons (sheet bottom bar on a phone); `more`: only the ⋯ menu. */
  part?: "all" | "primary" | "more";
}) {
  const router = useRouter();
  const { data: queue = [] } = useApprovalsQuery();
  const mode = deriveRunMode(run, approvalForRun(queue, run));
  const actions = useRunActions(
    (id) => router.push(`/activity/runs/${id}`),
    () => router.push("/activity/runs"),
  );
  const openFolderMutation = useOpenTaskRunFolderMutation();
  const { open: openNewTask } = useNewTask();
  const continueContext = useContinueTaskContext(run);
  const { data: workflows } = useWorkflowsQuery();
  const workflowDef =
    run.kind === "workflow" ? workflows?.find((w) => w.id === run.owner) : undefined;
  const definedPhaseIds = workflowDef?.phases.map((p) => p.id).filter((id): id is string => !!id);
  // Only the current stage's name is read (STOP confirm) — no ticking clock needed.
  const [now] = useState(Date.now);
  const current = buildStageRail(run, mode, definedPhaseIds, now).find((r) => r.current);
  const [handoverOpen, setHandoverOpen] = useState(false);

  return (
    <Row wrap gap="75">
      {part === "more" ? null : <ChatAboutButton about={runChatAbout(run)} />}
      <RunDetailActions
        agentId={run.kind === "agent" ? run.owner : undefined}
        currentStageName={current?.name}
        mode={mode}
        onContinueTask={() => openNewTask({ context: continueContext, ...continueFromRun(run) })}
        onDelete={() => actions.remove(run.runId, run.kind)}
        onHandover={() => setHandoverOpen(true)}
        onOpenFolder={
          run.kind === "workflow" && !isRemoteMode()
            ? () => openFolderMutation.mutate({ params: { runId: run.runId }, body: {} })
            : undefined
        }
        onPause={() => actions.pause(run)}
        onResume={(opts) => actions.resume(run, opts)}
        onStop={() => actions.stop(run)}
        part={part}
        pending={actions.stopping || actions.pausing || actions.resuming || actions.deleting}
        run={run}
      />
      {handoverOpen && (
        <HandoverRunDialog
          open
          onClose={() => setHandoverOpen(false)}
          onHandedOver={(id) => {
            setHandoverOpen(false);
            router.push(`/activity/runs/${id}`);
          }}
          run={run}
        />
      )}
    </Row>
  );
}

/**
 * Run detail (spec §5): status row, the one banner, About cards, metrics, then the stage rail beside
 * the LIVE / INPUT / OUTPUT body and the composer. Embedded (sheet): the rail is the LIVE tab's
 * sidebar only; on a phone it scrolls sideways above the log.
 */
export function RunDetail({
  run,
  embedded,
  onOpenApproval,
  onOpenPr,
  onOpenIssue,
  view: hostView,
  onViewChange,
}: RunDetailProps) {
  const t = useTranslations("runs.detail");
  const tLive = useTranslations("runs.live");
  const router = useRouter();
  const [logMode, setLogMode] = useLogMode();
  // The operator's explicit tab choice; until then a finished run opens on OUTPUT, a live one on LIVE.
  const [picked, setPicked] = useState<View | null>(null);
  const [selectedPhaseId, setSelectedPhaseId] = useState<string | null>(null);
  const [reviseOpen, setReviseOpen] = useState(false);
  const isPhone = useIsPhone();

  const { data: queue = [] } = useApprovalsQuery();
  const approval = approvalForRun(queue, run);
  const mode = deriveRunMode(run, approval);
  const terminal = mode === "done" || mode === "stopped" || mode === "error";
  const requested: string | null = hostView ?? picked;
  const view: View =
    requested === "live" || requested === "input" || requested === "output"
      ? requested
      : terminal
        ? "output"
        : "live";
  const pick = (v: View) => (onViewChange ? onViewChange(v) : setPicked(v));
  // The PR is shown once, in the header's result card — not as a banner action.
  const output = useRunArtifacts(run).find((a) => a.kind !== "pr");

  const actions = useRunActions(
    (id) => router.push(`/activity/runs/${id}`),
    () => router.push("/activity/runs"),
  );
  const openFolderMutation = useOpenTaskRunFolderMutation();
  // The run folder lives on the other computer in remote mode.
  const remote = isRemoteMode();
  const openFolder =
    run.kind === "workflow" && !remote
      ? () => openFolderMutation.mutate({ params: { runId: run.runId }, body: {} })
      : undefined;
  const openFile =
    run.kind === "workflow" && !remote && run.outputArtifactName
      ? () =>
          openFolderMutation.mutate({
            params: { runId: run.runId },
            body: { artifact: run.outputArtifactName },
          })
      : undefined;
  const { open: openNewTask } = useNewTask();
  const continueContext = useContinueTaskContext(run);
  const continueTask = () => openNewTask({ context: continueContext, ...continueFromRun(run) });

  const { data: workflows } = useWorkflowsQuery();
  const workflowDef =
    run.kind === "workflow" ? workflows?.find((w) => w.id === run.owner) : undefined;
  const definedPhaseIds = workflowDef?.phases.map((p) => p.id).filter((id): id is string => !!id);

  // A ticking clock is presentation, not state polling — it only runs while the run works or waits on me.
  const [now, setNow] = useState(Date.now);
  const ticking =
    mode === "running" || mode === "pausing" || mode === "approval" || mode === "question";
  useEffect(() => {
    if (!ticking) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ticking]);

  const childOf = useChildRuns(run);
  const rail = buildStageRailWithChildren(run, mode, definedPhaseIds, now, childOf);
  // Metrics and the composer's crew speak of the run's own phases, not its sub-runs'.
  const ownRail = rail.filter((r) => !r.sub);
  const current = rail.find((r) => r.current);
  const selected = pickSelectedRow(rail, selectedPhaseId);
  const maxRetries = workflowDef?.phases.find((p) => p.id === current?.phaseId)?.loop?.maxRetries;
  const allMetrics = buildRunMetrics(run, ownRail, maxRetries, now);
  // The summary strip: always the same five cells (an em dash where the run has no value).
  const metrics = allMetrics.filter((m) => m.key !== "confidence");
  const progressPct = Number.parseInt(allMetrics[0]?.value ?? "0", 10) || 0;

  const workflow = run.kind === "workflow";
  const selectedLive = workflow && selected?.stateKey === "running";
  // A sub-run's phase is read from the sub-run itself — the parent has no log for it.
  const logRunId = selected?.sub?.runId ?? run.runId;
  const logPhaseId = selected?.sub?.phaseId ?? selected?.phaseId;
  const stageStream = useStageRunLogStream(logRunId, selectedLive ? (logPhaseId ?? null) : null);
  const { data: stageLog } = useStageRunLogQuery(
    logRunId,
    workflow && !selectedLive ? logPhaseId : undefined,
    // fetch the finished last round by id, so a stale "latest" cache never shows an earlier round
    selected?.rounds.at(-1)?.stageRunId || undefined,
  );
  const agentStream = useRunLogStream(!workflow && run.logBase ? run.runId : null);
  const transcript = workflow
    ? selectedLive
      ? stageStream.text
      : (stageLog?.content ?? "")
    : agentStream.text;

  const phaseDefOf = (r: (typeof rail)[number]) =>
    (r.sub ? workflows?.find((w) => w.id === r.sub?.owner) : workflowDef)?.phases.find(
      (p) => p.id === (r.sub?.phaseId ?? r.phaseId),
    );
  const toolPhaseIds = new Set(
    rail.filter((r) => phaseDefOf(r)?.type === "tool").map((r) => r.phaseId),
  );
  const items = buildLiveFeed({
    toolPhaseIds,
    rail,
    selectedPhaseId: selected?.phaseId ?? null,
    transcript,
    messages: run.messages ?? [],
    terminal,
  });

  // The scrolling body (RailSplit). State, not a ref, so the hook re-attaches once it mounts.
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  // Streaming text grows inside one item, so the transcript length is part of the key.
  const { atBottom, scrollToBottom } = useFollowTail(
    body,
    `${logMode}:${items.length}:${transcript.length}`,
    view === "live",
  );

  const agent =
    run.kind === "agent"
      ? {
          id: run.owner,
          name: approval?.skill ?? run.processor?.name ?? run.owner,
          state: MODE_TONE[mode],
        }
      : undefined;

  // The sheet's status row already carries the state, so its LIVE tab drops the meta.
  const viewMeta =
    view === "live"
      ? embedded
        ? null
        : t("view.metaLive", { state: t(`mode.${mode}`), n: items.length })
      : view === "input"
        ? t("view.metaInput", {
            task: run.taskId ?? run.runId,
            n: run.attachments?.length ?? 0,
          })
        : null;

  // Spec §5: at most one banner, picked by severity.
  // A run waiting on sub-runs has nothing of its own to decide: each sub-run gets its own block.
  const blockedBy = run.blockedBy ?? [];
  const bannerKind =
    blockedBy.length > 0 && mode !== "error" ? null : pickRunBanner(mode, !!approval);
  const parkedStage =
    rail.find((r) => r.phaseId === run.parked?.phaseId) ?? rail.find((r) => r.current);
  // A stuck run's restart / give-up outranks the English outcome summary of the error banner.
  const stuck =
    run.status !== "done" && (run.stuck?.pendingRestart || run.stuck?.gaveUpAt)
      ? run.stuck
      : undefined;
  let banner: ReactNode = null;
  if (bannerKind === "approval" && approval)
    banner = (
      <RunApprovalBanner
        approval={approval}
        diffstat={run.diffstat}
        onOpenDetail={onOpenApproval && (() => onOpenApproval(approval.id))}
        onToggleRevise={() => setReviseOpen((o) => !o)}
        output={output}
        reviseOpen={reviseOpen}
      />
    );
  else if (bannerKind === "question" && approval)
    banner = (
      <RunQuestionBanner
        agentName={approval.skill}
        approvalId={approval.id}
        question={approval.summary ?? approval.text ?? approval.detail}
      />
    );
  else if (stuck) banner = <RunStuckBanner stuck={stuck} />;
  else if (bannerKind === "error")
    banner = (
      <RunErrorBanner
        onRerun={() => actions.resume(run, { mode: "fresh" })}
        reason={run.taskOutcomeSummary}
        rerunning={actions.resuming}
      />
    );
  else if (bannerKind === "parked")
    banner = (
      <RunParkedBanner
        onSkip={run.kind === "workflow" ? () => actions.skipParked(run) : undefined}
        run={run}
        skipping={actions.skipping}
        stage={parkedStage}
      />
    );
  else if (bannerKind === "limit") banner = <LimitPausedPanel now={now} run={run} />;
  // The one banner slot: the mode banner (approval > question > error > parked > limit),
  // else — only a finished run has it — the info line about what the run left behind.
  const slot =
    banner ??
    (mode === "done" ? (
      <RunArtifactInfo done onOpenFile={openFile} onOpenFolder={openFolder} run={run} />
    ) : null);
  // In the sheet the stage rail belongs to the LIVE tab only; the operator's todos stay in the
  // rail column on every tab so a finished run (opens on OUTPUT) still shows them.
  const showStages = !(embedded && view !== "live");
  const todos = run.operatorTodos?.items.length ? (
    <Container padding={["0", "200", "150", "200"]}>
      <OperatorTodosPanel todos={run.operatorTodos} />
    </Container>
  ) : null;

  return (
    <Stack data-testid={RunDetailTestId.Root} gap="0">
      <RunDetailHeader
        // In a sheet the actions sit in the sheet header (`RunHeaderActions`), like every sheet.
        // On a phone the header keeps only the ⋯ menu; the primary actions sit in the bottom bar.
        actions={
          embedded ? null : isPhone ? (
            <RunHeaderActions part="more" run={run} />
          ) : (
            <RunHeaderActions run={run} />
          )
        }
        agent={agent}
        compact={embedded}
        // Phone: four cells — progress already reads from the bar under the header.
        metrics={isPhone ? metrics.filter((m) => m.key !== "progress") : metrics}
        mode={mode}
        onOpenIssue={onOpenIssue}
        onOpenPr={onOpenPr}
        progressPct={progressPct}
        run={run}
      />
      {slot && (
        <Container data-testid={RunDetailTestId.BannerSlot} padding={["0", "300", "150", "300"]}>
          {slot}
        </Container>
      )}
      {blockedBy.length > 0 && (
        <RunBlockedBy blockedBy={blockedBy} onOpenApproval={onOpenApproval} />
      )}
      <RunReviewPasses
        onOpen={(id) => router.push(`/activity/runs/${id}`)}
        passes={run.reviewPasses ?? []}
      />
      <RailSplit
        bodyRef={setBody}
        footer={
          <RunComposer
            approval={approval}
            crew={
              workflow ? ownRail.map((r) => ({ key: r.phaseId, name: r.name, state: r.state })) : []
            }
            currentStageName={workflow ? current?.name : undefined}
            mode={mode}
            onSent={() => pick("live")}
            resume={actions.resume}
            resuming={actions.resuming}
            run={run}
          />
        }
        rail={
          showStages || todos ? (
            <Stack grow gap="0">
              {showStages && (
                <RunStageRail
                  horizontal={isPhone}
                  onOpenFolder={openFolder}
                  onSelect={setSelectedPhaseId}
                  rows={rail}
                  run={run}
                  selectedPhaseId={selected?.phaseId ?? null}
                />
              )}
              {todos}
            </Stack>
          ) : undefined
        }
        railAbove={isPhone}
        stacked={embedded || isPhone}
        toolbar={
          hostView ? undefined : (
            <Stack align="center" direction="row" gap="150" justify="between">
              <Stack data-testid={RunDetailTestId.ViewSwitch}>
                <Tabs onValueChange={(v) => pick(v as View)} value={view}>
                  <TabList>
                    <Tab value="live">
                      <Stack inline align="center" direction="row" gap="75">
                        <StatusDot size="75" tone={MODE_TONE[mode]} />
                        {t("view.live")}
                      </Stack>
                    </Tab>
                    <Tab value="input">{t("view.input")}</Tab>
                    <Tab value="output">
                      <Stack inline align="center" direction="row" gap="75">
                        {mode === "done" && <StatusDot size="75" tone="done" />}
                        {t("view.output")}
                      </Stack>
                    </Tab>
                  </TabList>
                </Tabs>
              </Stack>
              {viewMeta && (
                <Stack inline align="center" direction="row" gap="75">
                  {view === "live" && <StatusDot size="75" tone={MODE_TONE[mode]} />}
                  <Typography as="span" data-testid={RunDetailTestId.ViewMeta} type="labelSm">
                    {viewMeta}
                  </Typography>
                </Stack>
              )}
            </Stack>
          )
        }
      >
        {view === "live" && (
          <Container data-testid={RunDetailTestId.LiveViewport} position="relative">
            {/* a loop run's live tab is the loop panel, which has no tool log to fold */}
            {run.kind !== "loop" && (
              // In flow, so it reserves its own slim row above the first item (no overlap); sticky,
              // so it stays at the visible top-right of the scrolling body. Clicks pass through
              // the empty part of the row to the feed underneath.
              <Container
                data-testid={RunDetailTestId.FocusBar}
                pointerEvents="none"
                position="sticky"
                top="0"
                zIndex={1}
              >
                <Row align="center" justify="end">
                  {/* a solid pill so feed text scrolling under the bar stays readable */}
                  <Card background="surface" radius="lg">
                    <Container padding={["50", "150", "50", "150"]} pointerEvents="auto">
                      <ToggleField
                        checked={logMode === "focus"}
                        data-testid={RunDetailTestId.FocusToggle}
                        label={tLive("focusMode")}
                        labelCase="normal"
                        onChange={(on) => setLogMode(on ? "focus" : "full")}
                        size="sm"
                      />
                    </Container>
                  </Card>
                </Row>
              </Container>
            )}
            <RunLiveFeed focus={logMode === "focus"} items={items} run={run} />
            {!atBottom && (
              // Sticky at the visible bottom of the scrolling body; only the button takes clicks.
              <Container
                bottom="0"
                data-testid={RunDetailTestId.JumpBar}
                pointerEvents="none"
                position="sticky"
                zIndex={1}
              >
                <Row justify="center">
                  <Container padding={["0", "0", "150", "0"]} pointerEvents="auto">
                    <ZibbyIconButton
                      data-testid={RunDetailTestId.JumpToEnd}
                      icon="arrowDown"
                      label={tLive("jumpToEnd")}
                      onClick={scrollToBottom}
                    />
                  </Container>
                </Row>
              </Container>
            )}
          </Container>
        )}
        {view === "input" && <RunInputView run={run} />}
        {view === "output" && (
          <RunOutputView
            mode={mode}
            onContinueTask={continueTask}
            onOpenFolder={openFolder}
            run={run}
          />
        )}
      </RailSplit>
      {isPhone && !embedded && (
        <Container
          bottom="0"
          data-testid={RunDetailTestId.PhoneActionBar}
          position="sticky"
          zIndex={10}
        >
          <Surface>
            <Divider />
            <Container padding={["150", "200"]}>
              <RunHeaderActions part="primary" run={run} />
            </Container>
          </Surface>
        </Container>
      )}
    </Stack>
  );
}
