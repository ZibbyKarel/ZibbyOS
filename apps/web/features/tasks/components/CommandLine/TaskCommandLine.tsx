"use client";
import type { InboxRoadmapItem, TaskOutput } from "@zibby/contracts";
import {
  Button,
  Container,
  DropDownButton,
  type DropDownButtonItem,
  type IconName,
  Progress,
  Stack,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { useCallback, useMemo, useState } from "react";
import { VoiceStatusStrip, VoiceToggleButton, useVoiceMode } from "../../../chat";
import { useLimitsQuery } from "../../../limits";
import { ProjectSelect, useProjectsQuery } from "../../../projects";
import { type TaskSubmitResult, useTaskSubmit } from "../../hooks/useTaskSubmit";
import { INITIAL_LOOP_STATE, type LoopFormState, canSubmitLoop } from "../../loop";
import {
  type SchedulePreset,
  type TaskTarget,
  type TaskTargetKind,
  clockLabel,
  extractPaths,
  resolveScheduledAt,
} from "../../task";
import { ScheduledConfirmation } from "../ScheduledConfirmation";
import type { TaskAttachmentSet } from "../TaskAttachments";
import { CommandLine, type ScopeKind } from "./CommandLine";

/** A task reaches a run only through its project; a company/team tag would be
 *  inert on the task path (see `CreateTaskInputSchema.teamId`'s docblock). */
export const TASK_SCOPE_KINDS: readonly ScopeKind[] = ["project"];

export enum TaskCommandLineTestId {
  Root = "task-command-line-root",
  AckRow = "task-command-line-ack-row",
  AckDismiss = "task-command-line-ack-dismiss",
  /** The inline project chip (Phase 102, relocated here in Phase 118d — the generic
   *  `CommandLine` no longer knows what a "project" is) — beside the attach `+` in
   *  the bottom control row, rendered via `CommandLine`'s `leadingActions` slot. */
  ProjectSelector = "task-command-line-project-selector",
}

/** The honest, non-fabricated classification ack shown below the box after submit —
 *  ported verbatim from today's `CommandLine`'s own `AckInfo`. */
interface AckInfo {
  text: string;
  kind: string;
  exec: string;
}

function noop() {
  /* no-op default for TaskCommandLine's onClose */
}

export interface TaskCommandLineProps {
  /** An optional task title — passed straight through to the dispatched body. */
  title?: string;
  /** An optional terminal-output choice — passed straight through (undefined = inherit). */
  output?: TaskOutput;
  /** Phase 109: the operator's confirmed tool-grant set, passed straight through
   *  into `useTaskSubmit`'s dispatched body. Undefined/empty omits the field. */
  toolGrants?: string[];
  /** Prior-run context ("Continue in a new task") appended to the dispatched text. */
  context?: string;
  /** True when the caller's own live classify verdict says this text synthesizes a
   *  loop — flips the run control to "Run loop" and routes dispatch through the loop
   *  creation path. Defaults to false. */
  isLoop?: boolean;
  /** The Loop form state — read when `isLoop` is true. */
  loop?: LoopFormState;
  /** Show the compact classification ack row once a submit goes out. Default `false`. */
  showAck?: boolean;
  /** Fired with the raw create-task result as soon as it lands. */
  onLaunched?: (result: TaskSubmitResult) => void;
  /** Called once the launch settles. Defaults to a no-op. */
  onClose?: () => void;
  /** The one-shot seed for the per-task project scope. Defaults to `null`. */
  initialProjectId?: string | null;
  /** Mirrors the per-task project selection up whenever it changes. */
  onProjectChange?: (id: string | null) => void;
  /** An explicit destination used when the draft carries no `@`-mention (the entry select). */
  fallbackTarget?: TaskTarget;
  /** A linked inbox issue: dispatches through the inbox process endpoint (see `useTaskSubmit`). */
  issue?: InboxRoadmapItem;
  /** A TODO note id the server removes once the task exists. */
  todoId?: string;
  /** A prior workflow run this task starts from (see `useTaskSubmit`). */
  fromRunRef?: string;
  /** Run past the concurrency cap (see `useTaskSubmit`). */
  immediate?: boolean;
  /** Hides the inline project chip (the project is fixed, e.g. by a linked issue). */
  hideProject?: boolean;

  // Presentational pass-throughs, forwarded verbatim to the generic `CommandLine`.
  rows?: number;
  maxRows?: number;
  placeholder?: string;
  label?: string;
  initialText?: string;
  initialTarget?: TaskTarget;
  disabled?: boolean;
  chrome?: boolean;
  suggestions?: string[];
  showAttach?: boolean;
  submitLabel?: string;
  injectedTarget?: TaskTarget;
  onInjectedTargetConsumed?: () => void;
  onTextChange?: (text: string) => void;
  onTargetChange?: (target: TaskTarget | undefined) => void;
  onDraftChange?: (hasDraft: boolean) => void;
  onAttachmentsChange?: (set: TaskAttachmentSet) => void;
}

/**
 * The task-launch CONTAINER (Phase 118b; owns the project selector as of 118d):
 * composes the generic {@link CommandLine} — which owns only the draft (text,
 * `@`-mention target, attachments, highlights) — with everything task-launch:
 * {@link useTaskSubmit}, the schedule split-button, the project scope, the loop path,
 * and the honest classification ack row. A faithful relocation of what used to be
 * `CommandLine`'s own default (non-`onSubmit`) behaviour — see phase-118 plan — not a
 * redesign.
 *
 * Mirrors `CommandLine`'s emitted draft (`onTextChange`/`onTargetChange`/
 * `onAttachmentsChange`) into local state so `useTaskSubmit` — which stays
 * render-configured and unchanged — can be fed exactly as it was fed before, and
 * dispatches from that mirror rather than from `CommandLine`'s own internal state.
 * `CommandLine` is composed with `onSubmit`/`resetOnSubmit={false}` purely as an Enter-key
 * trigger; the actual dispatch (including scheduling and the loop path) is driven directly
 * from the split-button `renderTrailing` slot. The project selector — `ProjectSelect`,
 * scoped by the local `taskProjectId` — is injected into `CommandLine`'s own
 * `leadingActions` slot (Phase 118d: the generic composer no longer knows what a
 * "project" is).
 */
export function TaskCommandLine({
  title = "",
  output,
  toolGrants,
  context,
  isLoop = false,
  loop = INITIAL_LOOP_STATE,
  showAck = false,
  onLaunched,
  onClose = noop,
  initialProjectId,
  onProjectChange,
  fallbackTarget,
  issue,
  todoId,
  fromRunRef,
  immediate,
  hideProject = false,
  rows,
  maxRows,
  placeholder,
  label,
  initialText,
  initialTarget,
  disabled = false,
  chrome,
  suggestions,
  showAttach,
  submitLabel,
  injectedTarget,
  onInjectedTargetConsumed,
  onTextChange,
  onTargetChange,
  onDraftChange,
  onAttachmentsChange,
}: TaskCommandLineProps) {
  const t = useTranslations("tasks");

  // Mirrors of CommandLine's own internal draft — each setter ALSO forwards to the
  // same-named prop so an embedding parent (e.g. NewTaskDialog's classify preview)
  // keeps receiving onTextChange/onTargetChange/onProjectChange exactly as before.
  // Seed with the SAME initializer the generic CommandLine uses for its own `text`
  // (an `initialTarget` prefixes `@Name ` into the initial text) so the mirror matches
  // what the generic displays on mount — the generic does NOT emit `onTextChange` on
  // mount, so seeding `initialText` alone would leave the two desynced (a disabled Run
  // control / missing seed paths) until the first keystroke.
  const [draftText, setDraftText] = useState(() => {
    const base = initialText ?? "";
    if (!initialTarget) return base;
    const mention = `@${initialTarget.name} `;
    return base.length > 0 ? `${mention}${base}` : mention;
  });
  const [draftTarget, setDraftTarget] = useState<TaskTarget | undefined>(initialTarget);
  const [draftAttachments, setDraftAttachments] = useState<TaskAttachmentSet>({ files: [] });
  const [taskProjectId, setTaskProjectId] = useState<string | null>(() => initialProjectId ?? null);
  const [ack, setAck] = useState<AckInfo | null>(null);
  // Dictation: finished chunks queue here until CommandLine appends them to the draft.
  const [dictated, setDictated] = useState<string | undefined>(undefined);
  const appendDictated = useCallback(
    (chunk: string) => setDictated((prev) => (prev ? `${prev} ${chunk}` : chunk)),
    [],
  );
  const voice = useVoiceMode({ onFinal: appendDictated });
  const [scheduledWhen, setScheduledWhen] = useState<string | null>(null);
  // A stable "now" for this instance's lifetime — presets and the loop id's uniqueness
  // suffix resolve against it (lazy: Date.now() in render is lint-banned).
  const [now] = useState(() => Date.now());

  const { data: projects = [] } = useProjectsQuery();
  const selectedProject = useMemo(
    () => (taskProjectId ? (projects.find((p) => p.id === taskProjectId) ?? null) : null),
    [projects, taskProjectId],
  );
  const { data: limits } = useLimitsQuery();
  const resetsAt = limits?.rolling.resetsAt ?? null;

  const paths = useMemo(() => {
    const detected = extractPaths(draftText);
    const all = selectedProject?.path ? [selectedProject.path, ...detected] : detected;
    return [...new Set(all)];
  }, [draftText, selectedProject]);

  // The dispatched description: the operator's text plus, when continuing from a
  // prior run, that run's output appended as a labelled context block — ported
  // verbatim from today's CommandLine (never folded twice: the generic below never
  // receives `context`).
  const composedText = useMemo(
    () => (context ? `${draftText.trim()}\n\n---\n${t("context.heading")}\n${context}` : draftText),
    [draftText, context, t],
  );

  const { handleSubmit, busy } = useTaskSubmit({
    title,
    composedText,
    paths,
    attachmentSetId: draftAttachments.attachmentSetId,
    output,
    toolGrants,
    chosenTarget: draftTarget ?? fallbackTarget ?? null,
    issue,
    todoId,
    fromRunRef,
    immediate,
    isLoop,
    loop,
    now,
    text: draftText,
    onClose,
    setScheduledWhen,
    onLaunched,
  });

  const ackKindLabel: Record<TaskTargetKind, string> = {
    agent: t("commandLine.ack.kind.agent"),
    workflow: t("commandLine.ack.kind.workflow"),
    loop: t("commandLine.ack.kind.loop"),
    department: t("commandLine.ack.kind.department"),
    orchestrator: t("commandLine.ack.kind.orchestrator"),
  };

  const canRun = !disabled && (isLoop ? canSubmitLoop(loop) : draftText.trim().length > 2);

  /** The honest ack built from what's already known at the moment of submit — never a
   *  fabricated backend verdict. Ported verbatim from today's CommandLine. */
  function buildAck(): AckInfo | null {
    if (!canRun || busy) return null;
    if (isLoop) {
      return {
        text: draftText,
        kind: t("commandLine.ack.kind.loop"),
        exec: title.trim() || loop.objective || t("commandLine.ack.execFallback"),
      };
    }
    if (draftTarget) {
      return { text: draftText, kind: ackKindLabel[draftTarget.kind], exec: draftTarget.name };
    }
    return {
      text: draftText,
      kind: t("commandLine.ack.kind.auto"),
      exec: t("commandLine.ack.execPending"),
    };
  }

  /** Every submit path (Enter via the generic's onSubmit, the primary run action, or a
   *  schedule-menu item) funnels through here so the ack row — when enabled — always
   *  reflects the actual dispatch, computed at the same moment it fires. */
  function dispatch(scheduledAt: number | null) {
    if (showAck) {
      const info = buildAck();
      if (info) setAck(info);
    }
    handleSubmit(scheduledAt);
  }

  function run(preset: SchedulePreset) {
    dispatch(resolveScheduledAt(preset, now, resetsAt));
  }

  function handleTextChange(next: string) {
    setDraftText(next);
    onTextChange?.(next);
  }

  function handleTargetChange(next: TaskTarget | undefined) {
    setDraftTarget(next);
    onTargetChange?.(next);
  }

  function handleAttachmentsChange(next: TaskAttachmentSet) {
    setDraftAttachments(next);
    onAttachmentsChange?.(next);
  }

  /** Updates the LOCAL per-task project scope only — never mirrors up to any
   *  app-wide scope (there isn't one) — and reports the change via onProjectChange. */
  function handleProjectChange(id: string | null) {
    setTaskProjectId(id);
    onProjectChange?.(id);
  }

  const menuItems: DropDownButtonItem[] = [
    { id: "in-1h", label: t("schedule.in1h"), icon: "clock", onSelect: () => run("in-1h") },
    ...(resetsAt !== null && resetsAt > now
      ? [
          {
            id: "limit-reset",
            label: t("schedule.limitReset", { time: clockLabel(resetsAt) }),
            icon: "clock" as const,
            onSelect: () => run("limit-reset"),
          },
        ]
      : []),
  ];

  /** The schedule split-button — ignores the generic's own `{ canSubmit, submit }` api
   *  entirely and dispatches directly off the mirror instead, so scheduling and an
   *  empty-text loop dispatch both work without the generic ever knowing about either. */
  function renderTrailingControl(): ReactNode {
    const runIcon: IconName = isLoop ? "retry" : "play";
    const runLabel = submitLabel ?? (isLoop ? t("loop.submit") : t("classifyRun"));
    return (
      <DropDownButton
        disabled={!canRun || busy}
        icon={runIcon}
        intent="primary"
        label={runLabel}
        loading={busy}
        menuAriaLabel={t("commandLine.moreRunOptions")}
        menuItems={issue ? [] : menuItems}
        onClick={() => dispatch(null)}
        size="sm"
      />
    );
  }

  if (scheduledWhen !== null) return <ScheduledConfirmation when={scheduledWhen} />;

  return (
    <Stack data-testid={TaskCommandLineTestId.Root} direction="col" gap="150">
      {(voice.active || voice.transcribing) && (voice.interim || voice.transcribing) && (
        <VoiceStatusStrip
          interim={voice.interim}
          listening={voice.listening}
          transcribing={voice.transcribing}
        />
      )}
      <CommandLine
        chrome={chrome}
        disabled={disabled}
        initialTarget={initialTarget}
        initialText={initialText}
        injectedTarget={injectedTarget}
        injectedText={dictated}
        label={label}
        leadingActions={
          <>
            {voice.supported && <VoiceToggleButton active={voice.active} onToggle={voice.toggle} />}
            {!hideProject && (
              <Container data-testid={TaskCommandLineTestId.ProjectSelector}>
                <ProjectSelect
                  activeProjectId={taskProjectId}
                  onChange={handleProjectChange}
                  projects={projects}
                />
              </Container>
            )}
          </>
        }
        maxRows={maxRows}
        onAttachmentsChange={handleAttachmentsChange}
        onDraftChange={onDraftChange}
        onInjectedTargetConsumed={onInjectedTargetConsumed}
        onInjectedTextConsumed={() => setDictated(undefined)}
        onScopeChange={(kind, id) => {
          if (kind === "project") handleProjectChange(id ?? null);
        }}
        onSubmit={() => dispatch(null)}
        onTargetChange={handleTargetChange}
        onTextChange={handleTextChange}
        placeholder={placeholder}
        renderTrailing={renderTrailingControl}
        resetOnSubmit={false}
        rows={rows}
        scopeKinds={TASK_SCOPE_KINDS}
        showAttach={showAttach}
        submitLabel={submitLabel}
        suggestions={suggestions}
      />

      {showAck && ack && (
        <Stack align="center" data-testid={TaskCommandLineTestId.AckRow} direction="row" gap="150">
          <Container shrink={false} width="20px">
            <Progress indeterminate height="25" />
          </Container>
          <Stack grow gap="25" style={{ minWidth: 0 }}>
            <Typography size="sm" type="note">
              {t("commandLine.ack.headline", { kind: ack.kind, exec: ack.exec })}
            </Typography>
            <Typography mono truncate size="xs" type="note" variant="tertiary">
              {t("commandLine.ack.quoted", { text: ack.text })}
            </Typography>
          </Stack>
          <Button
            aria-label={t("commandLine.ack.dismissAria")}
            data-testid={TaskCommandLineTestId.AckDismiss}
            icon="x"
            intent="ghost"
            onClick={() => setAck(null)}
            size="sm"
          />
        </Stack>
      )}
    </Stack>
  );
}
