"use client";
import type { InboxRoadmapItem } from "@zibby/contracts";
import { Stack, TextInputField, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { issueTaskPrefill, itemKey } from "../../inbox/inbox";
import { useProjectsQuery } from "../../projects";
import { useTaskClassification } from "../hooks/useTaskClassification";
import { useTaskOutput } from "../hooks/useTaskOutput";
import { type TaskRouting, type TaskTarget, extractPaths } from "../task";
import { TaskCommandLine } from "./CommandLine/TaskCommandLine";
import { LoopComposer } from "./LoopComposer";
import { PlanPreview } from "./PlanPreview";
import { ENTRY_AUTO, TaskEntrySelect } from "./TaskEntrySelect";
import { TaskContextPanel } from "./TaskContextPanel";
import { TaskOutputField } from "./TaskOutputField";
import { ToolGrantsField } from "./ToolGrantsField";

/**
 * What opens the new-task sheet pre-filled (`useNewTask().open(preset)`). Every field is a
 * pre-fill, never a lock — the operator can still change it.
 */
export interface NewTaskPreset {
  /** Seeds the description (a voice transcript, a chat hand-off, an external trigger). */
  text?: string;
  /** Seeds the optional title. */
  title?: string;
  /** Pre-selects a destination ("Run workflow" opens the sheet with that workflow assigned). */
  target?: TaskTarget;
  /** Seeds the per-task project. */
  projectId?: string;
  /** Seeds the entry select: a department id (anything else falls back to automatic). */
  entry?: string;
  /**
   * An inbox issue the task is linked to: seeds title/text from it and submits through the inbox
   * process endpoint (issue lifecycle, roadmap record, back-ref and PR flow stay intact).
   */
  issue?: InboxRoadmapItem;
  /** A TODO note id the server removes once the task exists. */
  todo?: string;
  /** Run past the concurrency cap (a quick action flagged `immediate`). */
  immediate?: boolean;
  /**
   * Prior-run output carried into this task ("Continue in a new task"): shown as a read-only
   * "context added" panel and folded into the dispatched description.
   */
  context?: string;
  /** The prior workflow run: the server copies its output into the new run's `context/`. */
  fromRun?: string;
  /**
   * Automation run: the sheet shows only the one-off prompt and submits to the automation's trigger
   * endpoint (keeps the fire record) instead of creating a task. Every other field is ignored.
   */
  automation?: { id: string; name: string };
}

export interface NewTaskFormProps {
  onClose: () => void;
  preset?: NewTaskPreset;
  /** Mirrors the brief text as it is typed (the chat overlay's panel keeps it across a close). */
  onDraftChange?: (text: string) => void;
}

/**
 * The whole New Task flow, as the body of {@link NewTaskSheet} (Phase 11, collapsed onto the unified
 * {@link CommandLine} launcher in Phase 26): a single described intent, typed into one
 * growable input. The operator says what they want; a debounced classify shows a
 * compact "ZIBBY will…" {@link PlanPreview} — the *how* (single dispatch vs a
 * synthesized loop) is inferred, not chosen on a form. Assigning a destination is done
 * inline (typing `@Name` in the description opens CommandLine's own agent/workflow
 * search — there is no separate override picker); a synthesized Loop still gets its own
 * {@link LoopComposer} editor, entered through the SAME run control CommandLine renders
 * (its label switches to "Run loop"). File/folder paths referenced in the description
 * are highlighted inline and folded into the run's allowed directories automatically.
 * Submitting dispatches a task or — for a loop — creates the loop and starts its run.
 * Risky actions are still caught later by the approval gate.
 *
 * `text`/`target`/`taskProjectId` below are MIRRORS of CommandLine's own internal
 * state (it owns the textarea, the `@`-mention picker, and the inline project
 * picker) — this dialog only needs them to drive the live classify preview and
 * to decide whether the Loop editor should appear; the actual dispatch happens
 * inside CommandLine via {@link useTaskSubmit}.
 */
export function NewTaskForm({ onClose, preset, onDraftChange }: NewTaskFormProps) {
  const t = useTranslations("tasks");
  const tWork = useTranslations("tasksWork");
  const { data: projects } = useProjectsQuery();
  const departments = useDepartmentLookup();

  const issue = preset?.issue;
  const [prefill] = useState(() => (issue ? issueTaskPrefill(issue) : undefined));
  const initialText = preset?.text ?? prefill?.text;
  const initialTarget = preset?.target;
  const initialContext = preset?.context;
  // A linked issue belongs to its project, whatever the preset says.
  const initialProjectId = issue?.projectId ?? preset?.projectId ?? null;

  const [title, setTitle] = useState(preset?.title ?? prefill?.title ?? "");
  const [text, setText] = useState(initialText ?? "");
  const [target, setTarget] = useState<TaskTarget | undefined>(initialTarget);
  // The entry select: an explicit department is a hard override of the classifier; an
  // `@`-mention in the brief wins over it (the select mirrors the mention while present).
  const [entry, setEntry] = useState<string>(() =>
    preset?.entry && departments.get(preset.entry) ? preset.entry : ENTRY_AUTO,
  );
  const department = entry === ENTRY_AUTO ? undefined : departments.get(entry);
  const entryTarget: TaskTarget | undefined = department
    ? {
        kind: "department",
        id: department.id,
        name: department.name,
        glyph: departments.icon(department.id),
      }
    : undefined;
  const chosenTarget = target ?? entryTarget;
  const [checkedGrants, setCheckedGrants] = useState<string[]>([]);
  const [seededGrantsKey, setSeededGrantsKey] = useState<string | null>(null);
  // Phase 108: there is no app-wide "active project" scope any more — the
  // project is whatever CommandLine's own inline picker reports, mirrored up
  // here purely to drive this dialog's live preview (CommandLine folds the same
  // pick into the dispatched task's `paths` independently).
  const [taskProjectId, setTaskProjectId] = useState<string | null>(initialProjectId);

  const selectedProject = useMemo(
    () => (taskProjectId ? ((projects ?? []).find((p) => p.id === taskProjectId) ?? null) : null),
    [projects, taskProjectId],
  );

  // Every path referenced in the description — plus the picked project's
  // folder — feeds the live classify preview below (CommandLine folds the same set
  // into the dispatched task's allowed directories independently).
  const paths = useMemo(() => {
    const detected = extractPaths(text);
    const all = selectedProject?.path ? [selectedProject.path, ...detected] : detected;
    return [...new Set(all)];
  }, [text, selectedProject]);

  // Declared BEFORE the classify so the chosen sink can constrain it: a `pr` output
  // admits only PR-capable workflows, so the picker must never offer a unit the
  // dispatch would then refuse (`ClassifyTaskInput.output`).
  const output = useTaskOutput();

  const { activeRouting, loop, patchLoop } = useTaskClassification({
    text,
    paths,
    initialTarget,
    output: output.output,
  });

  // An explicit `@`-mention pick always wins over the live classify verdict. Computed
  // directly here rather than through the hook's `chosenKey`/`allTargets` (which stays
  // scoped to `activeRouting.candidates`) because the mention picker reaches the WHOLE
  // agent/workflow catalog — unlike the old "Předat" override select, it is never
  // limited to what the classifier itself ranked.
  const previewRouting: TaskRouting | null = chosenTarget
    ? {
        target: chosenTarget,
        confidence: 1,
        reason: t("target.chosenReason"),
        matchedTerms: [],
        candidates: activeRouting?.candidates ?? [chosenTarget],
        mode: "single",
        proposedLoop: null,
        paths: activeRouting?.paths ?? [],
        toolGrants: activeRouting?.toolGrants ?? [],
      }
    : activeRouting;
  // An issue always goes through the inbox process endpoint, never as a loop.
  const isLoop = !issue && !chosenTarget && activeRouting?.mode === "loop";

  // Seed the confirmed tool-grant set from a fresh proposal during render (the
  // same React-sanctioned "adjust state on prop change" pattern `useTaskClassification`
  // uses for the Loop form) — re-seeds only when the PROPOSAL itself changes, so an
  // operator edit (unchecking a box) survives an otherwise-identical re-render.
  const proposedGrants = previewRouting?.toolGrants ?? [];
  const proposedGrantsKey = JSON.stringify(proposedGrants);
  if (proposedGrantsKey !== seededGrantsKey) {
    setSeededGrantsKey(proposedGrantsKey);
    setCheckedGrants(proposedGrants);
  }

  // A chosen `file` output needs a filename — else CommandLine's run control stays
  // disabled, so the selection can't be silently dropped on submit.
  const outputReady = isLoop || output.outputReady;

  return (
    <Stack gap="150">
      <TextInputField
        label={t("title.label")}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t("title.placeholder")}
        value={title}
      />

      {initialContext && <TaskContextPanel context={initialContext} />}

      <TaskCommandLine
        chrome={false}
        context={initialContext}
        disabled={!outputReady}
        fallbackTarget={entryTarget}
        fromRunRef={preset?.fromRun}
        hideProject={Boolean(issue)}
        immediate={preset?.immediate}
        initialProjectId={initialProjectId}
        initialTarget={initialTarget}
        initialText={initialText}
        isLoop={isLoop}
        issue={issue}
        loop={loop}
        onClose={onClose}
        onProjectChange={setTaskProjectId}
        onTargetChange={setTarget}
        onTextChange={(next) => {
          setText(next);
          onDraftChange?.(next);
        }}
        output={output.output}
        rows={10}
        showAttach={!issue}
        title={title}
        todoId={preset?.todo}
        toolGrants={checkedGrants}
      />

      <TaskEntrySelect entry={entry} mention={target} onPick={setEntry} />

      {issue && (
        <Typography size="sm" type="text">
          {tWork("new.linkedIssue", { key: itemKey(issue) })}
        </Typography>
      )}

      {previewRouting && <PlanPreview routing={previewRouting} />}

      {isLoop && <LoopComposer onChange={patchLoop} state={loop} />}

      {!isLoop && !issue && (
        <>
          <TaskOutputField
            fileDest={output.fileDest}
            fileTo={output.fileTo}
            onFileDestChange={output.setFileDest}
            onFileToChange={output.setFileTo}
            onOutputTypeChange={output.setOutputType}
            outputType={output.outputType}
          />
          <ToolGrantsField
            checked={checkedGrants}
            onChange={setCheckedGrants}
            toolIds={proposedGrants}
          />
        </>
      )}
    </Stack>
  );
}
