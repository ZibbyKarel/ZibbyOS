"use client";

import {
  AnchoredSheet,
  AnchoredSheetTestId,
  AppFrameTestId,
  Button,
  ChainRouteStrip,
  type ChainRouteStripStep,
  Checkbox,
  Container,
  DiffView,
  type DiffHunk as DsDiffHunk,
  Markdown,
  MetricStrip,
  Row,
  SegmentedControl,
  Sheet,
  Stack,
  Tag,
  TextAreaField,
  Typography,
} from "@zibby/design-system";
import {
  type OperatorThreadReply,
  type PrReviewEvent,
  PrReviewEventSchema,
} from "@zibby/contracts";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RunFeedBannersTestId } from "../../runs/components/RunFeedBanners";
import {
  type RectLike,
  type SheetAnchor,
  anchorChanged,
  measureSheet,
} from "../../bridge/state/measure";
import { useDownloadApprovalText } from "../../downloads/hooks/useDownloadApprovalText";
import { DownloadBatchApproval } from "../../downloads/components/DownloadBatchApproval";
import { useInboxPrDiffQuery, useInboxPrThreadsQuery } from "../../inbox/queries";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { useTaskRunQuery } from "../../runs/queries/useTaskRunQuery";
import { useCheckpointArtifact } from "../../runs/useCheckpointArtifact";
import { OperatorTodosPanel } from "../../runs/components/OperatorTodosPanel";
import { useRunArtifacts } from "../../runs/useRunArtifacts";
import { useTaskQuery } from "../../tasks/queries";
import {
  HIGH_RISK_TYPES,
  approvalOrigin,
  formatWaited,
  gateTitleKey,
  sourceLinkKind,
} from "../approval";
import {
  AddressCommentsReview,
  addressApproveReplies,
  approveRequestBody,
} from "./AddressCommentsReview";
import { applyCheckpointTasks, parseCheckpointTasks } from "../checkpointTasks";
import { ApprovalPreview } from "./ApprovalPreview";
import { RunFilePreviews } from "../../runs/components/RunFilePreviews";
import { ReviewFindings } from "./ReviewFindings";
import { parseReviewDoc, serializeReviewDoc } from "../prReviewDoc";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useApproveMutation, useRejectMutation, useReviseMutation } from "../mutations";
import { useApprovalQuery } from "../queries";
import { useApprovalMachineName } from "../useApprovalMachineName";
import { useIsRemoteMode } from "../../remote/useDesktopBridge";
import { type SheetFrame, geometry } from "../../bridge/components/sheets/sheetTypes";

export enum ApprovalSheetTestId {
  /** "On <machine>": which instance the decision lands on (todo-40). */
  Machine = "approval-machine",
}

/** Maps this feature's `DiffHunk` (approval.ts) into the DS `DiffView`'s own shape. */
function toDsHunks(hunks: { h: string; lines: [kind: "add" | "del" | "ctx", text: string][] }[]) {
  const kindMap = { add: "add", del: "remove", ctx: "context" } as const;
  return hunks.map(
    (hunk): DsDiffHunk => ({
      header: hunk.h,
      lines: hunk.lines.map(([kind, text]) => ({ type: kindMap[kind], text })),
    }),
  );
}

/** `data-rk` of the rail card an approval sheet grows out of (set in `AppShell`'s NEEDS YOU rail). */
export const approvalRowKey = (id: string) => `approval:${id}`;

/**
 * Where the sheet sits: right of the approval's rail card, over the page (same geometry as the
 * Bridge's detail sheets). With no card on screen (collapsed dock, deep link) it hangs off the rail
 * itself; null when the shell isn't mounted (the caller falls back to the side `Sheet`).
 */
function useRailAnchor(id: string | null): SheetAnchor | null {
  const [anchor, setAnchor] = useState<SheetAnchor | null>(null);
  const last = useRef<SheetAnchor | null>(null);
  useLayoutEffect(() => {
    const main = document.querySelector<HTMLElement>(`[data-testid="${AppFrameTestId.Main}"]`);
    const root = main?.offsetParent;
    if (!id || !main || !root) {
      last.current = null;
      return;
    }
    const measure = () => {
      // Opened from a run sheet's approval card: sit beside that sheet, level with the card.
      const banner = document.querySelector(`[data-testid="${RunFeedBannersTestId.Approval}"]`);
      const runSheet = banner?.closest(`[data-testid="${AnchoredSheetTestId.Root}"]`);
      const card = document.querySelector(`[data-rk="${CSS.escape(approvalRowKey(id))}"]`);
      const rail = document.querySelector(`[data-testid="${AppFrameTestId.Rail}"]`);
      let row: RectLike | undefined =
        card?.getBoundingClientRect() ?? rail?.getBoundingClientRect();
      if (banner && runSheet) {
        const b = banner.getBoundingClientRect();
        const r = runSheet.getBoundingClientRect();
        row = { left: r.left, right: r.right, top: b.top, bottom: b.bottom, height: b.height };
      }
      if (!row) return;
      const next = measureSheet(root.getBoundingClientRect(), row, main.getBoundingClientRect());
      if (!card && !banner) next.eH = 0;
      if (!anchorChanged(next, last.current)) return;
      last.current = next;
      setAnchor(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    // The run sheet's card appears once its run has loaded.
    const mo = new MutationObserver(measure);
    mo.observe(root, { childList: true, subtree: true });
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [id]);
  return id ? anchor : null;
}

/**
 * `?approval=<id>` — the shell-level approval sheet (ZB-08), mounted once in
 * `AppShell` and driven purely by the search param so the rail's "→" and any
 * other deep link can open it over any page. Single-click approve everywhere
 * (D-014/O-13 overrides the spec's HoldButton-if-high-risk) — `highRisk` is
 * shown only as a `Tag` marker. A workflow stage checkpoint also offers "request
 * changes": a required note sends the step back to re-run instead of failing the run,
 * shown next to the phase's output so questions can be answered from the sheet.
 * A PR-review sign-off (an approval carrying `suggestedReviewEvent`) adds a review-type picker above Approve (todo-10),
 * and "write my own review" (todo-36): the operator's text replaces ZIBBY's review; blank only approves.
 */
export function ApprovalSheet({
  approvalId,
  onClose,
  anchor: anchorProp,
  frame,
}: {
  approvalId: string | null;
  onClose: () => void;
  /** Bridge detail sheet: sit at this anchor (with the sheet frame's nav) instead of beside the rail. */
  anchor?: SheetAnchor;
  frame?: SheetFrame;
}) {
  const t = useTranslations("policy.approvals.sheet");
  const tApprovals = useTranslations("approvals");
  const tc = useTranslations("common");
  const machineName = useApprovalMachineName();
  const remote = useIsRemoteMode();
  const departments = useDepartmentLookup();
  const router = useRouter();
  const { data: approval, isPending, isError, refetch } = useApprovalQuery(approvalId);
  const approve = useApproveMutation();
  const reject = useRejectMutation();
  const revise = useReviseMutation();
  const [reason, setReason] = useState("");
  // Which note the footer is collecting: a deny reason or a change request.
  const [mode, setMode] = useState<"deny" | "revise" | null>(null);
  // todo-10: the operator's review-type pick on a PR-review sign-off, keyed by approval
  // id so switching approvals in the open sheet falls back to the new suggestion.
  const [picked, setPicked] = useState<{ id: string; event: PrReviewEvent } | null>(null);
  // The operator's edits to the address-comments reply drafts, by thread id, keyed by approval id.
  const [edited, setEdited] = useState<{
    id: string;
    byThread: Record<string, OperatorThreadReply>;
  } | null>(null);
  // The operator's edits to the PR-review findings — comment text by finding index and the
  // indices they removed (todo-1) — keyed by approval id.
  const [reviewEdits, setReviewEdits] = useState<{
    id: string;
    byIndex: Record<number, string>;
    removed: number[];
  } | null>(null);
  // todo-36: the operator's own review replacing ZIBBY's, keyed by approval id.
  const [ownDraft, setOwnDraft] = useState<{ id: string; text: string } | null>(null);
  // A goal's message to a colleague: the operator's edit of its text, keyed by approval id.
  const [messageDraft, setMessageDraft] = useState<{ id: string; text: string } | null>(null);
  // The operator's task-list toggles on a stage checkpoint, keyed by approval id.
  const [taskDraft, setTaskDraft] = useState<{ id: string; checked: boolean[] } | null>(null);
  const [now] = useState(() => Date.now());
  const railAnchor = useRailAnchor(anchorProp ? null : approvalId);
  const anchor = anchorProp ?? railAnchor;
  // A 401 means the operator token is unset/wrong — say so instead of a bare failure.
  const decisionErrorText = (error: unknown) =>
    isOperatorTokenError(error)
      ? tApprovals("operatorTokenMissing")
      : error instanceof Error
        ? error.message
        : t("approveFailed");
  const reviewEvent =
    approval && picked?.id === approval.id ? picked.event : approval?.suggestedReviewEvent;
  const own = reviewEvent && ownDraft?.id === approval?.id ? ownDraft : null;
  // GitHub needs a body for anything but APPROVE.
  const ownBlocked = own !== null && !own.text.trim() && reviewEvent !== "APPROVE";
  const goalMessage =
    approval?.kind === "goal-message" && approval.preview?.kind === "message"
      ? approval.preview
      : null;
  const messageEdit =
    goalMessage && messageDraft && messageDraft.id === approval?.id ? messageDraft.text : null;
  // Sent only when changed; an emptied text cannot be approved.
  const messageText =
    goalMessage && messageEdit !== null && messageEdit.trim() !== goalMessage.body.trim()
      ? messageEdit.trim()
      : undefined;
  const messageBlocked = messageEdit !== null && !messageEdit.trim();

  // Best-effort parent chain: most gated runs ARE (or belong to) a task, whose
  // `subtasks` — when present — are this approval's chain route. A non-task
  // `runId` (e.g. a bare workflow run) 404s quietly and the strip is omitted.
  // A download batch's runId is no task: asking for one would only log a 404, every 5 s.
  const taskQuery = useTaskQuery(
    approval?.kind === "download-batch" ? "" : (approval?.runId ?? ""),
  );
  const task = taskQuery.data;
  const steps: ChainRouteStripStep[] =
    task?.subtasks.map((s) => ({
      code: (s.department ?? "?").toUpperCase(),
      name: s.department ? departments.name(s.department) : "",
      state: s.state,
    })) ?? [];

  // pr-address-comments: a reply for every shown open thread. Drafts come from the live threads
  // joined with the report; while those load (or fail) the task's own drafts keep approve working.
  const address = approval?.kind === "pr-address-comments" ? task?.prAddressComments : undefined;
  const { data: addressThreads } = useInboxPrThreadsQuery(
    address ? task?.projectId : undefined,
    address?.number,
  );
  const addressReplies: OperatorThreadReply[] = address
    ? addressApproveReplies(
        address,
        addressThreads,
        edited && edited.id === approval?.id ? edited.byThread : {},
      )
    : [];
  const filledReplies = addressReplies.filter((r) => r.body.trim()).length;

  const close = () => {
    setReason("");
    setMode(null);
    onClose();
  };

  // Leaving the page drops `?approval=` with it — calling `onClose` here would
  // push the old pathname back over the navigation.
  const navigate = (href: string) => {
    setReason("");
    setMode(null);
    router.push(href as Route);
  };

  const gateKey = approval ? gateTitleKey(approval) : null;
  // A stage checkpoint shows the finished phase's output (e.g. interview questions)
  // so the operator can answer right here instead of opening the run.
  const { data: gatedRun } = useTaskRunQuery(
    gateKey === "stage-approval" ? (approval?.runId ?? null) : null,
  );
  const checkpoint = useCheckpointArtifact(approval, gatedRun);
  const artifacts = useRunArtifacts(gatedRun);
  const checkpointTasks =
    checkpoint && !approval?.suggestedReviewEvent ? parseCheckpointTasks(checkpoint) : [];
  const taskStates =
    taskDraft &&
    taskDraft.id === approval?.id &&
    taskDraft.checked.length === checkpointTasks.length
      ? taskDraft.checked
      : checkpointTasks.map((task) => task.checked);
  const taskEdited = checkpointTasks.some((task, i) => task.checked !== taskStates[i]);
  const checkpointShown =
    checkpoint && taskEdited ? applyCheckpointTasks(checkpoint, taskStates) : checkpoint;
  // A PR-review checkpoint (it carries a suggested review type) renders its findings as cards.
  const reviewDoc =
    checkpoint && approval?.suggestedReviewEvent ? parseReviewDoc(checkpoint) : null;
  const ownEdits = reviewEdits && reviewEdits.id === approval?.id ? reviewEdits : null;
  const findingEdits = ownEdits?.byIndex ?? {};
  const removedFindings = ownEdits?.removed ?? [];
  // The review document to send: only when the operator changed something, else the agent's own.
  const editedReviewDocument =
    reviewDoc && (Object.keys(findingEdits).length > 0 || removedFindings.length > 0)
      ? serializeReviewDoc(
          reviewDoc.summary,
          reviewDoc.findings
            .map((f, i) => ({ ...f, body: findingEdits[i] ?? f.body }))
            .filter((_, i) => !removedFindings.includes(i)),
        )
      : undefined;
  // Everything removed: "" would be dropped from the request and the API would post the agent's
  // original findings, so it goes as a bare own review — which GitHub only takes as APPROVE.
  const reviewEmptied = !own && editedReviewDocument === "";
  const emptiedBlocked = reviewEmptied && reviewEvent !== "APPROVE";
  // Code context for the findings: the PR of the review task behind the gated workflow run.
  const reviewTask = useTaskQuery(reviewDoc ? (gatedRun?.taskId ?? "") : "").data;
  const { data: reviewDiff } = useInboxPrDiffQuery(
    reviewTask?.projectId,
    reviewTask?.prReview?.number,
  );
  const tArtifacts = useTranslations("runs.artifacts");
  const origin = approval ? approvalOrigin(approval, task) : null;
  // A download batch is decided by its own form (files + folder), never by a bare approve.
  const isDownload = approval?.kind === "download-batch";
  const downloadText = useDownloadApprovalText(approval ? [approval] : []);
  const download = approval ? downloadText(approval) : null;
  const body = !approvalId ? null : isPending ? (
    <QueryLoading />
  ) : isError || !approval ? (
    <QueryError onRetry={() => void refetch()} />
  ) : (
    <Stack gap="250">
      <Stack gap="100">
        <Row gap="100">
          <Tag tone="neutral">{download?.kind ?? approval.kind}</Tag>
          {approval.riskType && HIGH_RISK_TYPES.has(approval.riskType) && (
            <Tag icon="warn" tone="blocked">
              {t("highRisk")}
            </Tag>
          )}
        </Row>
        {gateKey && <Typography type="h3">{t(`gate.${gateKey}`)}</Typography>}
        {approval.text == null && <Typography type="h3">{approval.detail}</Typography>}
        <Typography type="note" variant="tertiary">
          {download?.agent ?? approval.skill} ·{" "}
          {t("waited", { waited: formatWaited(approval.requestedAt) })}
        </Typography>
      </Stack>

      {origin && (
        <Stack gap="50">
          <Typography type="labelSm" variant="tertiary">
            {t("sourceTitle")}
          </Typography>
          <Row wrap gap="150">
            <Tag tone="neutral">{t(`origin.${origin.origin}`)}</Tag>
            {origin.url && (
              <a href={origin.url} rel="noopener noreferrer" target="_blank">
                <Typography size="sm" tone="accent" type="text">
                  {t(`sourceLink.${sourceLinkKind(origin.url)}`)} ↗
                </Typography>
              </a>
            )}
            {origin.href && (
              <Button intent="ghost" onClick={() => navigate(origin.href ?? "")} size="sm">
                {t("openInZibby")}
              </Button>
            )}
          </Row>
        </Stack>
      )}

      {/* An earlier phase's manual items (e.g. act's report at the next gate); the gated
          phase's own list is the checkpoint below, so it is not repeated. */}
      {gatedRun?.operatorTodos &&
        gatedRun.operatorTodos.phase !== gatedRun.stageRuns?.at(-1)?.phaseId && (
          <OperatorTodosPanel todos={gatedRun.operatorTodos} />
        )}

      {artifacts.length > 0 && (
        <Stack gap="50">
          <Typography type="labelSm" variant="tertiary">
            {tArtifacts("title")}
          </Typography>
          <Row wrap gap="100">
            {artifacts.map((a) =>
              a.kind === "pr" ? (
                <a href={a.href} key={a.kind} rel="noopener noreferrer" target="_blank">
                  <Typography size="sm" tone="accent" type="text">
                    {tArtifacts("openPr")} ↗
                  </Typography>
                </a>
              ) : (
                <Button intent="ghost" key={a.label} onClick={a.open} size="sm">
                  {a.kind === "folder"
                    ? tArtifacts("openFolder")
                    : tArtifacts("openFile", { name: a.label })}
                </Button>
              ),
            )}
          </Row>
        </Stack>
      )}

      {gatedRun?.kind === "workflow" && <RunFilePreviews enabled run={gatedRun} />}

      {/* Plain-text detail is the whole description — shown in full, line breaks kept. */}
      {/* A pending download lists its files in the form below; a decided one gets one line. */}
      {download && approval.status !== "pending" && (
        <Typography type="text">{download.request}</Typography>
      )}
      {approval.text != null && !isDownload && (
        <Container maxHeight="50vh" overflow="auto">
          <Typography leading="relaxed" style={{ whiteSpace: "pre-wrap" }} type="text">
            {approval.text}
          </Typography>
        </Container>
      )}

      <MetricStrip
        items={[
          { label: t("metric.action"), value: download?.action ?? approval.action },
          {
            label: t("metric.severity"),
            value: tApprovals(`severity.${approval.risk}`),
          },
          { label: t("metric.department"), value: approval.department ?? "—" },
        ]}
      />

      {approval.consequence && <Typography type="text">{approval.consequence}</Typography>}

      {isDownload && <DownloadBatchApproval batchId={approval.runId} onDecided={close} />}

      {own ? (
        <TextAreaField
          data-testid="own-review-body"
          hint={t("ownReview.hint")}
          label={t("ownReview.label")}
          onChange={(e) => setOwnDraft({ id: approval.id, text: e.target.value })}
          value={own.text}
        />
      ) : checkpoint && reviewDoc && reviewDoc.findings.length > 0 ? (
        <ReviewFindings
          approvalId={approval.id}
          diff={reviewDiff?.diff}
          edits={findingEdits}
          findings={reviewDoc.findings}
          onEdit={(index, body) =>
            setReviewEdits({
              id: approval.id,
              byIndex: { ...findingEdits, [index]: body },
              removed: removedFindings,
            })
          }
          onRemove={(index) =>
            setReviewEdits({
              id: approval.id,
              byIndex: findingEdits,
              removed: [...removedFindings, index],
            })
          }
          prUrl={reviewTask?.prReview?.url}
          removed={removedFindings}
          summary={reviewDoc.summary}
        />
      ) : checkpoint ? (
        <>
          {checkpointTasks.length > 0 && approval && (
            <Stack data-testid="checkpoint-tasks" gap="100">
              <Typography type="labelSm" variant="tertiary">
                {t("chooseItems")}
              </Typography>
              {checkpointTasks.map((task, i) => (
                <Row gap="100" key={i}>
                  <Checkbox
                    checked={taskStates[i] ?? false}
                    label={task.text}
                    onChange={(next) =>
                      setTaskDraft({
                        id: approval.id,
                        checked: taskStates.map((c, j) => (j === i ? next : c)),
                      })
                    }
                  />
                  <Typography type="note">{task.text}</Typography>
                </Row>
              ))}
            </Stack>
          )}
          <Container data-testid="checkpoint-output" maxHeight="50vh" overflow="auto">
            <Markdown escapeHtml source={checkpointShown ?? checkpoint} />
          </Container>
        </>
      ) : null}

      {approval.kind === "pr-address-comments" && task?.prAddressComments && (
        <AddressCommentsReview
          now={now}
          onRepliesChange={(next) => {
            // Keep only the rows that changed; untouched rows keep following the baseline.
            const changed = next.filter(
              (r, i) =>
                r.body !== addressReplies[i]?.body || r.resolve !== addressReplies[i]?.resolve,
            );
            setEdited({
              id: approval.id,
              byThread: {
                ...(edited?.id === approval.id ? edited.byThread : {}),
                ...Object.fromEntries(changed.map((r) => [r.threadId, r])),
              },
            });
          }}
          replies={addressReplies}
          task={task}
        />
      )}

      {goalMessage ? (
        <Stack gap="100">
          <Typography data-testid="goal-message-to" type="labelSm" variant="tertiary">
            {t("goalMessage.to", { to: goalMessage.to })}
          </Typography>
          {approval.status === "pending" ? (
            <TextAreaField
              data-testid="goal-message-text"
              hint={t("goalMessage.hint")}
              label={t("goalMessage.label")}
              onChange={(e) => setMessageDraft({ id: approval.id, text: e.target.value })}
              value={messageEdit ?? goalMessage.body}
            />
          ) : (
            <Markdown escapeHtml source={approval.messageText ?? goalMessage.body} />
          )}
        </Stack>
      ) : (
        approval.kind !== "pr-address-comments" &&
        approval.preview?.kind === "message" && (
          <Container maxHeight="50vh" overflow="auto">
            <Markdown escapeHtml source={approval.preview.body} />
          </Container>
        )
      )}

      {approval.preview?.kind === "diff" && (
        <DiffView
          hunks={toDsHunks(approval.preview.hunks)}
          stat={{
            files: 1,
            additions: approval.preview.hunks.flatMap((h) => h.lines).filter((l) => l[0] === "add")
              .length,
            deletions: approval.preview.hunks.flatMap((h) => h.lines).filter((l) => l[0] === "del")
              .length,
          }}
        />
      )}

      {(approval.preview?.kind === "command" || approval.preview?.kind === "cart") && (
        <ApprovalPreview
          labels={{
            cart: tApprovals("previewCart"),
            total: tApprovals("previewTotal"),
            targets: tApprovals("previewTargets"),
            sendTo: tApprovals("previewSendTo"),
          }}
          preview={approval.preview}
        />
      )}

      {steps.length > 0 && (
        <Stack gap="100">
          <Typography type="labelSm" variant="tertiary">
            {t("chainTitle")}
          </Typography>
          <ChainRouteStrip size="compact" steps={steps} />
        </Stack>
      )}
    </Stack>
  );

  // Approve / revise / deny (+ the PR-review type picker). `compact` = the anchored sheet's header.
  const decision = (compact: boolean) =>
    approval && (
      <Stack gap="150">
        {/* todo-10: a PR-review sign-off — the server's suggestion is preselected; nothing
          but this approve posts APPROVE / REQUEST_CHANGES. */}
        {reviewEvent && (
          <Stack gap="50">
            <Typography id="review-event-label" type="labelSm" variant="tertiary">
              {t("reviewEvent.label")}
            </Typography>
            <SegmentedControl
              ariaLabel={t("reviewEvent.label")}
              ariaLabelledby="review-event-label"
              items={PrReviewEventSchema.options.map((value) => ({
                value,
                label: t(`reviewEvent.${value}`),
              }))}
              onChange={(value) =>
                setPicked({ id: approval.id, event: PrReviewEventSchema.parse(value) })
              }
              value={reviewEvent}
            />
          </Stack>
        )}
        {machineName && (
          <Typography
            data-testid={ApprovalSheetTestId.Machine}
            tone={remote ? "accent" : undefined}
            type="note"
            variant="secondary"
          >
            {tApprovals("onMachine", { name: machineName })}
          </Typography>
        )}
        <Row wrap gap="100">
          <Button
            block={!compact}
            disabled={ownBlocked || emptiedBlocked || messageBlocked}
            intent="primary"
            loading={approve.isPending}
            onClick={() =>
              approve.mutate(
                {
                  params: { id: approval.id },
                  body: {
                    ...approveRequestBody(
                      address ? addressReplies : undefined,
                      reviewEvent,
                      own ? own.text.trim() : editedReviewDocument,
                      own !== null || reviewEmptied,
                    ),
                    ...(messageText ? { messageText } : {}),
                    ...(taskEdited && checkpointShown
                      ? { checkpointArtifact: checkpointShown }
                      : {}),
                  },
                },
                { onSuccess: close },
              )
            }
            size={compact ? "sm" : undefined}
          >
            {address
              ? tApprovals(address.fixedSha ? "approvePushReplies" : "approveReplies", {
                  n: filledReplies,
                })
              : t(own ? "ownReview.submit" : reviewEvent ? "submitReview" : "approve")}
          </Button>
          {reviewEvent && (
            <Button
              block={!compact}
              data-testid="own-review-toggle"
              intent="ghost"
              onClick={() => setOwnDraft(own ? null : { id: approval.id, text: "" })}
              size={compact ? "sm" : undefined}
            >
              {t(own ? "ownReview.cancel" : "ownReview.start")}
            </Button>
          )}
          {gateKey === "stage-approval" && (
            <Button
              block={!compact}
              intent="secondary"
              onClick={() => setMode("revise")}
              size={compact ? "sm" : undefined}
            >
              {t("revise")}
            </Button>
          )}
          <Button
            block={!compact}
            intent="secondary"
            onClick={() => setMode("deny")}
            size={compact ? "sm" : undefined}
          >
            {t("deny")}
          </Button>
        </Row>
        {!compact && approve.isError && (
          <Typography data-testid="approval-approve-error" size="sm" tone="bad" type="text">
            {decisionErrorText(approve.error)}
          </Typography>
        )}
      </Stack>
    );

  // The note field lives in the footer, not the scrolling body — below a long
  // checkpoint output it would open out of sight.
  const footer =
    !approval || isDownload || approval.status !== "pending" ? null : mode ? (
      <Stack gap="150">
        <TextAreaField
          autoFocus
          data-testid="approval-note"
          hint={t(mode === "revise" ? "reviseHint" : "reasonHint")}
          label={t(mode === "revise" ? "reviseLabel" : "reasonLabel")}
          onChange={(e) => setReason(e.target.value)}
          value={reason}
        />
        <Row gap="100">
          <Button
            block
            intent="secondary"
            onClick={() => {
              setMode(null);
              setReason("");
            }}
          >
            {t("cancel")}
          </Button>
          {mode === "revise" ? (
            <Button
              block
              disabled={!reason.trim()}
              intent="primary"
              loading={revise.isPending}
              onClick={() =>
                revise.mutate(
                  { params: { id: approval.id }, body: { note: reason.trim() } },
                  { onSuccess: close },
                )
              }
            >
              {t("confirmRevise")}
            </Button>
          ) : (
            <Button
              block
              intent="primary"
              loading={reject.isPending}
              onClick={() =>
                reject.mutate(
                  { params: { id: approval.id }, body: reason ? { reason } : {} },
                  { onSuccess: close },
                )
              }
            >
              {t("confirmDeny")}
            </Button>
          )}
        </Row>
        {(reject.isError || revise.isError) && (
          <Typography data-testid="approval-deny-error" size="sm" tone="bad" type="text">
            {decisionErrorText(reject.error ?? revise.error)}
          </Typography>
        )}
      </Stack>
    ) : (
      decision(false)
    );

  useEffect(() => {
    if (!anchor) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (anchor && approvalId) {
    return (
      <AnchoredSheet
        {...(anchorProp ? geometry(anchorProp, frame) : {})}
        actions={
          approval && approval.status === "pending" && !mode && !isDownload
            ? decision(true)
            : undefined
        }
        closeLabel={tApprovals("sheetClose")}
        copiedLabel={tc("copied")}
        copyId={approval?.id}
        copyLabel={tc("copyId")}
        eraserHeight={anchor.eH}
        eraserLeft={anchor.eL}
        eraserTop={anchor.eT}
        footer={
          mode ? (
            footer
          ) : approve.isError ? (
            <Typography data-testid="approval-approve-error" size="sm" tone="bad" type="text">
              {decisionErrorText(approve.error)}
            </Typography>
          ) : undefined
        }
        height={anchor.height}
        kind={download?.kind ?? approval?.kind ?? t("title")}
        left={anchor.left}
        onClose={close}
        title={approval ? (download?.agent ?? approval.skill) : t("title")}
        tone={approval?.status === "pending" ? "blocked" : "neutral"}
        top={anchor.top}
        width={anchor.width}
      >
        <Container padding={["150", "250"]}>{body}</Container>
      </AnchoredSheet>
    );
  }

  return (
    <Sheet
      footer={footer}
      onClose={close}
      open={Boolean(approvalId)}
      title={approval ? (download?.agent ?? approval.skill) : t("title")}
      width="lg"
    >
      {body}
    </Sheet>
  );
}
