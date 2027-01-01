"use client";

import { useMemo, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import {
  Alert,
  Button,
  DetailTable,
  EngineBadge,
  IconTile,
  MarkdownEditor,
  Panel,
  Stack,
  StatusDot,
  Tag,
  TextAreaField,
  TextInputField,
  Toggle,
  Typography,
} from "@zibby/design-system";
import { DetailLayout } from "../../components/DetailLayout/DetailLayout";
import { useDetailSaveState } from "../../components/DetailLayout/saveState";
import { SCHEDULE_TIME_ZONE, nextRuns, relativeLabel } from "./schedule";
import { useNow } from "../../hooks/useNow";
import { useCronLabel } from "./useCronLabel";
import { useUndoableDelete } from "../../components/Toaster/undoableDelete";
import {
  type AiEngine,
  type Automation,
  automationTakesPrompt,
  isCompanyArmed,
} from "@zibby/contracts";
import { useMachineConfigQuery } from "../machine";
import { QueryError } from "../../components/LoadError/QueryError";
import { QueryLoading } from "../../components/LoadingState/QueryLoading";
import { AutomationFormFields, useAutomationFormState } from "./components/AutomationFormFields";
import { AutomationEngineFields } from "./components/AutomationEngineFields";
import { useNewTask } from "../tasks";
import { TriggerFields } from "./components/TriggerFields";
import { AutomationFires } from "./components/AutomationFires";
import {
  useDeleteAutomationMutation,
  useTriggerAutomationMutation,
  useUpdateAutomationMutation,
} from "./mutations";
import { getAutomationsQueryKey, useAutomationQuery } from "./queries";
import { useAutomationEngineBadge } from "./useAutomationEngineBadge";
import { useQuickActionsQuery } from "../quick-actions/queries";
import { useUpdateQuickActions } from "../quick-actions/useUpdateQuickActions";

export enum AutomationDetailScreenTestId {
  Save = "automation-detail-save",
  Run = "automation-detail-run",
  Delete = "automation-detail-delete",
  Pin = "automation-detail-pin",
  Name = "automation-detail-name",
  Description = "automation-detail-description",
  Toggle = "automation-detail-toggle",
}

/** How many upcoming cron fires the "next runs" card lists. */
const NEXT_RUNS = 7;

export interface AutomationDetailScreenProps {
  automationId: string;
}

/**
 * The `/work/automations/:id` detail page — the card's Edit action NAVIGATES here,
 * the page IS the edit surface. Three shapes, keyed on `automation.system` and
 * `automation.target.type` (Phase 116e):
 * - **system**: schedule-only ({@link AutomationFormFields}) with a top-right
 *   Save that sends `{ trigger }` alone — everything else is server-owned.
 * - **task** (the "prompt automation" shape, Phase 116b): the SAME
 *   `CommandLine` surface the create dialog uses, seeded from the stored spec —
 *   its own send action IS the save, so there is no top-right Save here.
 * - anything else (a legacy `agent`/`workflow`/`briefing` target predating
 *   `task`): a minimal schedule-only fallback so the page never crashes,
 *   without rebuilding the retired target/prompt pickers.
 * Every action sits top-right: Run now (the trigger mutation) and Delete, a
 * light delete: no dialog, back to the list with a 5 s "Undo" pill, the DELETE only sent when it expires.
 * A system automation offers no Delete (the server
 * 409s it anyway). The enable toggle sits in the status slot, is independent of
 * Save and saves straight away (`{ enabled }` only).
 */
export function DetailScreen({ automationId }: AutomationDetailScreenProps) {
  const query = useAutomationQuery(automationId);
  if (query.isError) return <QueryError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <QueryLoading />;
  if (!query.data) return null;
  // The form captures its defaults at mount — key by automation so a different id remounts.
  return <AutomationEditor automation={query.data} key={query.data.id} />;
}

function AutomationEditor({ automation }: { automation: Automation }) {
  const t = useTranslations("automations");
  const tk = useTranslations();
  const format = useFormatter();
  const locale = useLocale();
  const cronLabel = useCronLabel();
  const now = useNow(60_000);
  const router = useRouter();
  const updateAutomation = useUpdateAutomationMutation();
  const deleteAutomation = useDeleteAutomationMutation();
  const triggerAutomation = useTriggerAutomationMutation();
  const removeWithUndo = useUndoableDelete();
  const { open: openNewTask } = useNewTask();
  const { data: machineConfig } = useMachineConfigQuery();
  const otherMachine = !isCompanyArmed(automation.companyId, machineConfig);
  const quickActions = useQuickActionsQuery().data;
  const { update: updateQuickActions, pending: pinPending } = useUpdateQuickActions(
    quickActions ?? [],
  );
  const engineBadge = useAutomationEngineBadge(automation);
  const form = useAutomationFormState(automation);
  const [nameDraft, setNameDraft] = useState(automation.name ?? "");
  const [descriptionDraft, setDescriptionDraft] = useState(automation.description ?? "");
  const [taskText, setTaskText] = useState(
    automation.target.type === "task" ? automation.target.text : "",
  );

  const [engineDraft, setEngineDraft] = useState<AiEngine | "">(automation.engine ?? "");
  const [engineModelDraft, setEngineModelDraft] = useState(automation.engineModel ?? "");

  const isSystem = automation.system ?? false;
  const target = automation.target;
  const isTask = target.type === "task";
  const name = automation.name ?? automation.id;
  // Only a `task` automation carries a prompt, so only it can be pinned as a quick action.
  const pinId = `automation:${automation.id}`;
  const pinned = quickActions?.some((x) => x.id === pinId) ?? false;
  const togglePin = () =>
    updateQuickActions((latest) => {
      if (latest.some((x) => x.id === pinId)) return latest.filter((x) => x.id !== pinId);
      if (target.type !== "task") return latest;
      // Label/text are a fallback copy — the widget reads the live ones via `automationId`.
      return [
        ...latest,
        {
          id: pinId,
          automationId: automation.id,
          label: name.slice(0, 80),
          text: target.text.slice(0, 8000),
        },
      ];
    });
  // The engine override applies to agent targets only (a task automation may resolve
  // to one); `null` clears it. Never sent for a system automation (server-owned).
  const hasEngine = !isSystem && (target.type === "task" || target.type === "agent");
  // Same-value writes are no-ops server-side; only a CHANGE needs the operator token.
  const engineBody = hasEngine
    ? {
        engine: engineDraft || null,
        engineModel: engineDraft === "opencode" && engineModelDraft ? engineModelDraft : null,
      }
    : {};
  // System AND the legacy schedule-only fallback both persist ONLY the trigger —
  // the target/name (system: server-owned; legacy: no picker to edit it with) never
  // moves through this path.
  const scheduleBody = {
    trigger: form.buildTrigger(),
    // A system automation's name/description are server-owned (the server 409s a change).
    ...(isSystem ? {} : { name: nameDraft.trim(), description: descriptionDraft.trim() }),
    ...engineBody,
  };
  // The `task` automation's own save body: the instruction is edited as Markdown,
  // and the stored routing target + attachments are preserved as-is.
  const taskBody =
    target.type === "task"
      ? {
          trigger: form.buildTrigger(),
          name: nameDraft.trim(),
          description: descriptionDraft.trim(),
          target: { ...target, text: taskText.trim() },
          approval: form.buildApproval(),
          ...engineBody,
        }
      : undefined;
  const body = taskBody ?? scheduleBody;
  const { saveState, markSaved } = useDetailSaveState(body, updateAutomation.isPending);
  const save = () =>
    updateAutomation.mutate(
      { params: { id: automation.id }, body },
      { onSuccess: () => markSaved(body) },
    );

  const triggerKind =
    automation.trigger.type === "cron"
      ? t("triggerCron")
      : automation.trigger.type === "event"
        ? t("triggerEvent")
        : t("triggerSignal");
  const cronExpr = automation.trigger.type === "cron" ? automation.trigger.expr : undefined;
  const upcoming = useMemo(
    () => (cronExpr ? nextRuns(cronExpr, new Date(now), NEXT_RUNS) : []),
    [cronExpr, now],
  );

  return (
    <>
      <DetailLayout
        actions={
          <>
            <Button
              data-testid={AutomationDetailScreenTestId.Run}
              icon="play"
              intent="ghost"
              loading={triggerAutomation.isPending}
              onClick={() =>
                automationTakesPrompt(automation.target)
                  ? openNewTask({ automation: { id: automation.id, name } })
                  : triggerAutomation.mutate({ params: { id: automation.id }, body: {} })
              }
              size="sm"
            >
              {t("runNow")}
            </Button>
            {isTask && quickActions && (
              <Button
                data-testid={AutomationDetailScreenTestId.Pin}
                icon="pin"
                intent="ghost"
                loading={pinPending}
                onClick={togglePin}
                size="sm"
              >
                {pinned ? t("unpinQuickAction") : t("pinQuickAction")}
              </Button>
            )}
            {!isSystem && (
              <Button
                data-testid={AutomationDetailScreenTestId.Delete}
                icon="trash"
                intent="danger"
                onClick={() => {
                  removeWithUndo({
                    id: automation.id,
                    listKey: getAutomationsQueryKey(),
                    message: tk("common.deletedUndo", { name }),
                    commit: () =>
                      deleteAutomation.mutateAsync({
                        params: { id: automation.id },
                        fetchOptions: { keepalive: true },
                      }),
                  });
                  router.push("/work/automations");
                }}
                size="sm"
              >
                {tk("common.delete")}
              </Button>
            )}
            <Button
              data-testid={AutomationDetailScreenTestId.Save}
              disabled={
                !form.canSave() ||
                (!isSystem && nameDraft.trim().length === 0) ||
                (isTask && taskText.trim().length === 0)
              }
              icon="check"
              intent="primary"
              loading={updateAutomation.isPending}
              onClick={save}
              size="sm"
            >
              {t("save")}
            </Button>
          </>
        }
        breadcrumb={[{ label: t("title"), href: "/work/automations" }, { label: name }]}
        description={automation.description}
        eyebrow={t("detailEyebrow", { kind: triggerKind })}
        icon="clock"
        mark={
          <EngineBadge {...engineBadge}>
            <IconTile
              glyph={isTask ? "spark" : "clock"}
              radius="default"
              size="lg"
              tone="neutral"
            />
          </EngineBadge>
        }
        saveState={saveState}
        side={
          !isSystem ? (
            <Panel header={t("detailsPanel")} padding="200">
              <Stack gap="150">
                <TextInputField
                  data-testid={AutomationDetailScreenTestId.Name}
                  label={t("nameLabel")}
                  onChange={(e) => setNameDraft(e.target.value)}
                  value={nameDraft}
                />
                <TextAreaField
                  data-testid={AutomationDetailScreenTestId.Description}
                  hint={t("descriptionHint")}
                  label={t("descriptionLabel")}
                  onChange={(e) => setDescriptionDraft(e.target.value)}
                  rows={2}
                  value={descriptionDraft}
                />
                {hasEngine && (
                  <AutomationEngineFields
                    engine={engineDraft}
                    engineModel={engineModelDraft}
                    onEngineChange={setEngineDraft}
                    onEngineModelChange={setEngineModelDraft}
                  />
                )}
              </Stack>
            </Panel>
          ) : undefined
        }
        status={
          <Stack align="center" direction="row" gap="75">
            <StatusDot tone={automation.enabled ? "done" : "idle"} />
            <Typography type="bodySm" variant="secondary">
              {automation.enabled ? t("active") : t("off")}
            </Typography>
            <Toggle
              checked={automation.enabled}
              data-testid={AutomationDetailScreenTestId.Toggle}
              disabled={otherMachine}
              label={t("toggleLabel", { name })}
              onChange={() =>
                updateAutomation.mutate({
                  params: { id: automation.id },
                  body: { enabled: !automation.enabled },
                })
              }
              size="md"
            />
          </Stack>
        }
        tags={cronExpr ? <Tag mono>{cronExpr}</Tag> : undefined}
        title={name}
      >
        {!isSystem && !isTask ? <Alert severity="info">{t("legacyEditNote")}</Alert> : null}
        <Panel
          header={t("triggerLabel")}
          headerEnd={cronExpr ? cronLabel(cronExpr) : undefined}
          padding="200"
        >
          {isSystem ? <AutomationFormFields isSystem form={form} /> : <TriggerFields form={form} />}
        </Panel>
        {target.type === "task" && !isSystem ? (
          <Panel header={t("instructionLabel")} padding="200">
            <MarkdownEditor
              ariaLabel={t("instructionLabel")}
              label={t("instructionLabel")}
              onChange={setTaskText}
              value={taskText}
            />
          </Panel>
        ) : null}
        {upcoming.length > 0 ? (
          <Panel header={tk("bridge.widgets.automationRuns.nextRuns")} padding={["50", "200"]}>
            <DetailTable
              rows={upcoming.map((at) => ({
                cells: [
                  <Typography mono as="span" key="d" type="code">
                    {format.dateTime(at, {
                      weekday: "short",
                      day: "numeric",
                      month: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      timeZone: SCHEDULE_TIME_ZONE,
                    })}
                  </Typography>,
                  relativeLabel(at.getTime(), now, locale),
                ],
              }))}
            />
          </Panel>
        ) : null}
        <Panel header={t("firesTitle")} padding="200">
          <AutomationFires automationId={automation.id} />
        </Panel>
      </DetailLayout>
    </>
  );
}
