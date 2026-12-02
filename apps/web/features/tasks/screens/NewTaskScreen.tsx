"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { Attachment, InboxRoadmapItem } from "@zibby/contracts";
import {
  Button,
  ChainRouteStrip,
  Container,
  IconTile,
  Panel,
  SelectField,
  Stack,
  TextInputField,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { issueHref } from "../../inbox/components/IssueRow";
import { issueTaskPrefill, itemKey, latestTaskId, parseIssueRef } from "../../inbox/inbox";
import { useProcessInboxItemMutation } from "../../inbox/mutations";
import { useInboxItemsQuery } from "../../inbox/queries";
import { useProjectsQuery } from "../../projects";
import { getTodoQueryKey } from "../../todo/queries/useTodoQuery";
import { CommandLine } from "../components/CommandLine/CommandLine";
import { TASK_SCOPE_KINDS } from "../components/CommandLine/TaskCommandLine";
import { TaskAttachments } from "../components/TaskAttachments";
import { ENTRY_AUTO, TaskEntrySelect } from "../components/TaskEntrySelect";
import { useClassifyTaskMutation, useCreateTaskMutation } from "../mutations";
import { type TaskTarget, extractPaths, toApiTarget, toClientTarget } from "../task";

/**
 * `/work/tasks/new`. TODO 7: `?issue=<projectId>/<itemId>` (the issue detail's "process") mounts
 * the form linked to that inbox issue once it is loaded, so the prefill happens exactly once.
 */
export function NewTaskScreen() {
  const issueRef = useSearchParams().get("issue");
  return issueRef ? <IssueNewTask issueRef={issueRef} /> : <NewTaskForm />;
}

function IssueNewTask({ issueRef }: { issueRef: string }) {
  const t = useTranslations("tasksWork");
  const { data, isPending } = useInboxItemsQuery();
  const ref = parseIssueRef(issueRef);
  const issue = data?.items.find((i) => i.projectId === ref?.projectId && i.id === ref.itemId);
  if (issue) return <NewTaskForm issue={issue} />;
  if (isPending) return <QueryLoading />;
  return (
    <Container padding={["300", "350"]}>
      <Typography type="text">{t("new.issueMissing")}</Typography>
    </Container>
  );
}

/**
 * ZB-04b: a simplified, dedicated create page (not the
 * classify-driven `NewTaskDialog`/`CommandLine`). The **entry** choice is the
 * hard override this deliverable calls for: auto-classification, an explicit
 * department bypasses classification entirely (`TaskTargetSchema`'s
 * `{kind:"department"}`, DNA "explicit target overrides the classifier").
 */
function NewTaskForm({ issue }: { issue?: InboxRoadmapItem }) {
  const t = useTranslations("tasksWork");
  const router = useRouter();
  const [prefill] = useState(() => (issue ? issueTaskPrefill(issue) : undefined));
  // ZB-12: the chat dock's "CREATE TASK" lands here prefilled — `?text=` seeds
  // the description and `?entry=<departmentId>` the explicit entry (only a real
  // department id is honoured; anything else falls back to automatic).
  const searchParams = useSearchParams();
  const prefillEntry = searchParams.get("entry");
  // TODO 17: the TODO widget's Implement lands here with `?title=` + `?todo=<id>`; the id rides
  // the create body so the server removes the note once the task exists.
  const todoId = searchParams.get("todo") ?? undefined;
  const queryClient = useQueryClient();
  const { data: projects = [] } = useProjectsQuery();
  const departments = useDepartmentLookup();

  const [title, setTitle] = useState(() => prefill?.title ?? searchParams.get("title") ?? "");
  const [initialText] = useState(() => prefill?.text ?? searchParams.get("text") ?? "");
  const [text, setText] = useState(initialText);
  // An `@`-mention in the brief (picked or typed) is an explicit target — it wins
  // over the entry select until the operator picks an entry manually, and skips
  // classification, like the dialog's composer.
  const [mentionTarget, setMentionTarget] = useState<TaskTarget | undefined>();
  // A linked issue belongs to its project — the select is locked to it (one option).
  const [projectId, setProjectId] = useState(issue?.projectId ?? "");
  const [entry, setEntry] = useState<string>(() =>
    prefillEntry && departments.get(prefillEntry) ? prefillEntry : ENTRY_AUTO,
  );
  const [attachmentSet, setAttachmentSet] = useState<{
    attachmentSetId?: string;
    files: Attachment[];
  }>({ files: [] });

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === projectId),
    [projects, projectId],
  );

  const paths = useMemo(() => {
    const detected = extractPaths(text);
    return selectedProject?.path ? [...new Set([selectedProject.path, ...detected])] : detected;
  }, [text, selectedProject]);

  const classify = useClassifyTaskMutation();
  useEffect(() => {
    if (mentionTarget || entry !== ENTRY_AUTO || text.trim().length <= 2) return;
    const handle = setTimeout(() => classify.mutate({ body: { text, paths } }), 350);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- classify is a stable mutation ref
  }, [mentionTarget, entry, text, paths]);

  const createTask = useCreateTaskMutation();
  const processIssue = useProcessInboxItemMutation();
  const isPending = createTask.isPending || processIssue.isPending;

  const department = departments.get(entry);
  const chosenTarget = mentionTarget
    ? toApiTarget(mentionTarget)
    : entry !== ENTRY_AUTO && department
      ? { kind: "department" as const, id: department.id, name: department.name }
      : undefined;
  const previewTarget = chosenTarget
    ? { name: chosenTarget.name }
    : classify.data
      ? toClientTarget(classify.data.body.target)
      : null;

  // The title is optional — left blank, the server derives one from the brief (Haiku,
  // with a deterministic first-line fallback).
  const canSubmit = text.trim().length > 0 && !isPending;

  function submit() {
    if (!canSubmit) return;
    if (issue) {
      // Through the inbox process endpoint, so the issue lifecycle, roadmap record, back-ref
      // and PR flow stay as before; the edits ride along as a one-shot task override.
      processIssue.mutate(
        {
          body: {
            projectId: issue.projectId,
            itemId: issue.id,
            title: title.trim() || undefined,
            text,
            target: chosenTarget,
          },
        },
        {
          onSuccess: (res) => {
            const taskId = latestTaskId(res.body);
            router.push((taskId ? `/work/tasks/${taskId}` : issueHref(issue)) as Route);
          },
        },
      );
      return;
    }
    createTask.mutate(
      {
        body: {
          title: title.trim() || undefined,
          text,
          paths,
          attachmentSetId: attachmentSet.attachmentSetId,
          target: chosenTarget,
          todoId,
        },
      },
      {
        onSuccess: (res) => {
          if (todoId) void queryClient.invalidateQueries({ queryKey: getTodoQueryKey() });
          router.push(`/work/tasks/${res.body.task.id}` as Route);
        },
      },
    );
  }

  return (
    <Container padding={["300", "350"]}>
      <Stack wrap direction="row" gap="300">
        <Stack gap="200" style={{ flex: "1 1 480px", minWidth: 0 }}>
          <Typography type="h1">{t("new.title")}</Typography>

          <TextInputField
            label={t("new.field.title")}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("new.field.titlePlaceholder")}
            value={title}
          />

          <CommandLine
            chrome={false}
            initialText={initialText}
            label={t("new.field.brief")}
            onScopeChange={(kind, id) => {
              if (kind === "project" && !issue) setProjectId(id ?? "");
            }}
            onSubmit={submit}
            onTargetChange={setMentionTarget}
            onTextChange={setText}
            placeholder={t("new.field.briefPlaceholder")}
            renderTrailing={() => null}
            resetOnSubmit={false}
            rows={6}
            scopeKinds={TASK_SCOPE_KINDS}
            showAttach={false}
          />

          <Stack wrap direction="row" gap="150">
            <TaskEntrySelect
              entry={entry}
              mention={mentionTarget}
              onPick={(value) => {
                // A manual pick overrides the @-tag (explicit choice wins over the mention).
                setMentionTarget(undefined);
                setEntry(value);
              }}
            />
            <SelectField
              label={t("new.field.project")}
              onValueChange={setProjectId}
              options={
                issue
                  ? [{ value: issue.projectId, label: issue.project.name }]
                  : [
                      { value: "", label: t("filter.all") },
                      ...projects.map((p) => ({ value: p.id, label: p.name })),
                    ]
              }
              value={projectId}
            />
          </Stack>

          {issue ? (
            <Typography size="sm" type="text">
              {t("new.linkedIssue", { key: itemKey(issue) })}
            </Typography>
          ) : (
            // The process endpoint carries no attachments — the issue's own are on its record.
            <TaskAttachments onChange={setAttachmentSet} value={attachmentSet} />
          )}

          <Stack direction="row" gap="100">
            <Button intent="ghost" onClick={() => router.push("/activity/runs" as Route)}>
              {t("new.cancel")}
            </Button>
            <Button disabled={!canSubmit} intent="primary" loading={isPending} onClick={submit}>
              {t("new.submit")}
            </Button>
          </Stack>
        </Stack>

        <Panel header={t("new.routePreviewHeader")} style={{ flex: "0 1 340px", minWidth: 280 }}>
          <Stack gap="150">
            <Stack align="center" direction="row" gap="100">
              <IconTile glyph="compass" size="md" />
              <Typography size="sm" type="text">
                {previewTarget
                  ? t("new.routeSuggest", { target: previewTarget.name })
                  : t("new.routeIdle")}
              </Typography>
            </Stack>
            {!mentionTarget && chosenTarget && department && (
              <ChainRouteStrip
                size="compact"
                steps={[{ code: department.code, name: department.name, state: "thinking" }]}
              />
            )}
          </Stack>
        </Panel>
      </Stack>
    </Container>
  );
}
