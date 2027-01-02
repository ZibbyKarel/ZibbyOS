import { useQueryClient } from "@tanstack/react-query";
import type { InboxRoadmapItem, TaskOutput } from "@zibby/contracts";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext } from "react";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { issueHref, latestTaskId } from "../../inbox/inbox";
import { useProcessInboxItemMutation } from "../../inbox/mutations";
import { useCreateLoopMutation } from "../../loops";
import { type LoopFormState, buildCreateLoopBody, canSubmitLoop, makeLoopId } from "../loop";
import { useCreateTaskMutation } from "../mutations";
import { getTodoQueryKey } from "../../todo/queries/useTodoQuery";
import { type TaskTarget, toApiTarget, whenLabel } from "../task";

/** How long the scheduled confirmation lingers before the dialog closes itself. */
const CONFIRM_LINGER_MS = 1600;

/** The create-task outcome, exactly as the backend reports it. */
export type TaskSubmitResult =
  | { outcome: "dispatched"; runRef: string }
  | { outcome: "pending"; task: { id: string } }
  | { outcome: "scheduled"; task: { scheduledAt: number } };

/** Set where navigating away is wrong (the chat overlay's side panel): shows the created run in place instead of routing to it. */
export const TaskRunOpenerContext = createContext<((runRef: string) => void) | null>(null);

export interface UseTaskSubmitArgs {
  title: string;
  /** The dispatched description (operator text plus any folded-in prior context). */
  composedText: string;
  paths: string[];
  attachmentSetId?: string;
  output: TaskOutput | undefined;
  /**
   * Phase 109: the operator's confirmed tool-grant set (from {@link ToolGrantsField},
   * via `CommandLine`'s pass-through prop). Undefined/empty omits the field from the
   * dispatched body entirely — the ceiling is still enforced server-side regardless.
   */
  toolGrants?: string[];
  /** An explicit single-dispatch target, or null for auto (the backend classifies). */
  chosenTarget: TaskTarget | null;
  isLoop: boolean;
  loop: LoopFormState;
  now: number;
  /** The raw operator text — guards an empty single dispatch. */
  text: string;
  onClose: () => void;
  setScheduledWhen: (when: string | null) => void;
  /** Fired with the raw result as soon as it lands — before the outcome branching
   *  (navigate / close / linger-then-close) runs. Lets a caller that embeds this hook
   *  (e.g. the CommandLine composite) observe the launch without re-implementing the
   *  dispatched/pending/scheduled handling itself. */
  onLaunched?: (result: TaskSubmitResult) => void;
  /**
   * A linked inbox issue: the dispatch goes through the inbox process endpoint (issue lifecycle,
   * roadmap record, back-ref and PR flow stay intact); title/text/target ride along as a
   * one-shot task override. Paths, attachments, output, grants and loops don't apply.
   */
  issue?: InboxRoadmapItem;
  /** A TODO note id: rides the create body so the server marks the note handled once the task exists. */
  todoId?: string;
  /** The workflow run whose output the server hands to the new task. */
  fromRunRef?: string;
  /** Run past the concurrency cap (a quick action flagged `immediate`). */
  immediate?: boolean;
}

export interface UseTaskSubmit {
  /** `scheduledAt` is resolved by the caller per action (e.g. a DropDownButton's
   *  "now" / "in 1h" / "when limits reset" options) — `null` runs immediately. */
  handleSubmit: (scheduledAt: number | null) => void;
  /** True while a create-task or create-loop mutation is in flight. */
  busy: boolean;
}

/**
 * Owns dispatch: a single task (auto or to an explicit target), or a loop (create the
 * loop, then enter it through a task carrying its loop target so the scheduler's
 * defer/limit/budget machinery owns the run). A dispatched run routes to `/dashboard?run=`
 * (F8d — `/runs` is gone); a scheduled one shows the lingering confirmation, then
 * closes.
 */
export function useTaskSubmit({
  title,
  composedText,
  paths,
  attachmentSetId,
  output,
  toolGrants,
  chosenTarget,
  isLoop,
  loop,
  now,
  text,
  onClose,
  setScheduledWhen,
  onLaunched,
  issue,
  todoId,
  fromRunRef,
  immediate,
}: UseTaskSubmitArgs): UseTaskSubmit {
  const router = useRouter();
  const openRun = useContext(TaskRunOpenerContext);
  const queryClient = useQueryClient();
  const { mutate: processIssue, isPending: processingIssue } = useProcessInboxItemMutation();
  const { mutate: createTask, isPending: creatingTask } = useCreateTaskMutation();
  const { mutate: createLoop, isPending: creatingLoop } = useCreateLoopMutation();
  const busy = creatingTask || creatingLoop || processingIssue;

  const handleCreateTaskSuccess = useCallback(
    (res: Parameters<typeof selectApiResponseBody>[0]) => {
      const result = selectApiResponseBody(res) as TaskSubmitResult;
      if (todoId) void queryClient.invalidateQueries({ queryKey: getTodoQueryKey() });
      onLaunched?.(result);
      // A dispatched run opens by its run ref; a `pending` task opens by its task id —
      // the feed row flips from the pending task to its run in place, and the Archive
      // screen keeps the selection because it matches `runId` OR `taskId`.
      if (result.outcome === "dispatched" && openRun) {
        openRun(result.runRef);
        return;
      }
      if (result.outcome === "pending" && openRun) {
        openRun(result.task.id);
        return;
      }
      if (result.outcome === "dispatched") {
        router.push(`/dashboard?run=${encodeURIComponent(result.runRef)}` as Route);
        onClose();
        return;
      }
      if (result.outcome === "pending") {
        router.push(`/dashboard?run=${encodeURIComponent(result.task.id)}` as Route);
        onClose();
        return;
      }
      setScheduledWhen(whenLabel(result.task.scheduledAt, now));
      setTimeout(onClose, CONFIRM_LINGER_MS);
    },
    [router, openRun, onClose, now, setScheduledWhen, onLaunched, todoId, queryClient],
  );

  const submitSingle = useCallback(
    (scheduledAt: number | null) => {
      // An explicit pick (pre-selected or chosen) sends a target; auto omits it so the
      // backend classifies — byte-for-byte the un-seeded behaviour.
      createTask(
        {
          body: {
            title: title.trim() || undefined,
            text: composedText,
            paths,
            ...(attachmentSetId ? { attachmentSetId } : {}),
            scheduledAt,
            ...(chosenTarget ? { target: toApiTarget(chosenTarget) } : {}),
            ...(output ? { output } : {}),
            ...(toolGrants && toolGrants.length > 0 ? { toolGrants } : {}),
            ...(todoId ? { todoId } : {}),
            ...(fromRunRef ? { fromRunRef } : {}),
            ...(immediate ? { immediate: true } : {}),
          },
        },
        { onSuccess: handleCreateTaskSuccess },
      );
    },
    [
      todoId,
      fromRunRef,
      immediate,
      chosenTarget,
      createTask,
      title,
      composedText,
      paths,
      attachmentSetId,
      output,
      toolGrants,
      handleCreateTaskSuccess,
    ],
  );

  const submitIssue = useCallback(
    (linked: InboxRoadmapItem) => {
      processIssue(
        {
          body: {
            projectId: linked.projectId,
            itemId: linked.id,
            title: title.trim() || undefined,
            text: composedText,
            target: chosenTarget ? toApiTarget(chosenTarget) : undefined,
          },
        },
        {
          onSuccess: (res) => {
            const taskId = latestTaskId(res.body);
            // In the chat overlay the created task opens in its panel, not behind it.
            if (openRun) {
              if (taskId) openRun(taskId);
              else onClose();
              return;
            }
            router.push(
              (taskId
                ? `/dashboard?run=${encodeURIComponent(taskId)}`
                : issueHref(linked)) as Route,
            );
            onClose();
          },
        },
      );
    },
    [processIssue, title, composedText, chosenTarget, router, openRun, onClose],
  );

  const submitLoop = useCallback(
    (scheduledAt: number | null) => {
      const seed = title.trim() || loop.objective;
      const loopId = makeLoopId(seed, now);
      const body = buildCreateLoopBody(loop, loopId, title);
      createLoop(
        { body },
        {
          onSuccess: () => {
            // Every loop enters through a task carrying its loop target — the scheduler's
            // defer/limit/budget machinery owns the dispatch (immediate when scheduledAt is
            // null, deferred otherwise). There is no direct loop-run start: only a task runs.
            createTask(
              {
                body: {
                  title: title.trim() || undefined,
                  text: composedText,
                  paths,
                  ...(attachmentSetId ? { attachmentSetId } : {}),
                  scheduledAt,
                  target: { kind: "loop", id: loopId, name: body.name ?? seed.slice(0, 80) },
                  ...(toolGrants && toolGrants.length > 0 ? { toolGrants } : {}),
                  ...(todoId ? { todoId } : {}),
                  ...(fromRunRef ? { fromRunRef } : {}),
                  ...(immediate ? { immediate: true } : {}),
                },
              },
              { onSuccess: handleCreateTaskSuccess },
            );
          },
        },
      );
    },
    [
      loop,
      title,
      now,
      composedText,
      paths,
      attachmentSetId,
      toolGrants,
      todoId,
      fromRunRef,
      immediate,
      createLoop,
      createTask,
      handleCreateTaskSuccess,
    ],
  );

  const handleSubmit = useCallback(
    (scheduledAt: number | null) => {
      if (busy) return;
      if (issue) {
        if (text.trim().length > 0) submitIssue(issue);
        return;
      }
      if (isLoop) {
        if (!canSubmitLoop(loop)) return;
        submitLoop(scheduledAt);
        return;
      }
      if (text.trim().length <= 2) return;
      submitSingle(scheduledAt);
    },
    [busy, issue, isLoop, loop, text, submitIssue, submitLoop, submitSingle],
  );

  return { handleSubmit, busy };
}
