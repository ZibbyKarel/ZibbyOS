"use client";

import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button, Panel, Stack, StatusDot, Tag, Typography } from "@zibby/design-system";
import { DetailLayout } from "../../components/DetailLayout/DetailLayout";
import { useDetailSaveState } from "../../components/DetailLayout/saveState";
import {
  RegistryConnectedPanel,
  RegistryOriginPanel,
  RegistryUsagePanel,
} from "../registries/components/RegistryDetailSide";
import { useUndoableDelete } from "../../components/Toaster/undoableDelete";
import type { HookWithUsage } from "@zibby/contracts";
import { QueryError } from "../../components/LoadError/QueryError";
import { QueryLoading } from "../../components/LoadingState/QueryLoading";
import { HookFormFields, useHookFormState } from "./components/HookFormFields";
import { useDeleteHookMutation, useUpdateHookMutation } from "./mutations";
import { getHooksQueryKey, useHookQuery } from "./queries";
import { isOperatorTokenError } from "../../state/operatorToken";
import { OperatorTokenNotice } from "../ai-providers";

export enum HookDetailScreenTestId {
  Save = "hook-detail-save",
  Delete = "hook-detail-delete",
}

export interface HookDetailScreenProps {
  hookId: string;
}

/**
 * The `/hooks/:id` detail page (N4e, on the N4c template) — the card's
 * Configure action NAVIGATES here, the page IS the edit surface (the same
 * {@link HookFormFields} the create dialog renders, id locked) and Save/Delete
 * sit top-right. Delete is a light delete: no dialog, the page returns to the list with
 * a 5 s "Undo" pill and the DELETE is only sent when that expires (`useUndoableDelete`).
 */
export function DetailScreen({ hookId }: HookDetailScreenProps) {
  const query = useHookQuery(hookId);
  if (query.isError) return <QueryError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <QueryLoading />;
  if (!query.data) return null;
  // The form captures its defaults at mount — key by hook so a different id remounts.
  return <HookEditor hook={query.data} key={query.data.id} />;
}

function HookEditor({ hook }: { hook: HookWithUsage }) {
  const t = useTranslations();
  const router = useRouter();
  const updateHook = useUpdateHookMutation();
  const deleteHook = useDeleteHookMutation();
  const removeWithUndo = useUndoableDelete();
  const form = useHookFormState(hook);

  const name = hook.name ?? hook.id;
  const patch = form.buildPatch();
  const { saveState, markSaved } = useDetailSaveState(patch, updateHook.isPending);

  return (
    <>
      <DetailLayout
        actions={
          <>
            <Button
              data-testid={HookDetailScreenTestId.Delete}
              icon="trash"
              intent="danger"
              onClick={() => {
                removeWithUndo({
                  id: hook.id,
                  listKey: getHooksQueryKey(),
                  message: t("common.deletedUndo", { name }),
                  commit: () =>
                    deleteHook.mutateAsync({
                      params: { id: hook.id },
                      fetchOptions: { keepalive: true },
                    }),
                });
                router.push("/system/registries/hooks");
              }}
              size="sm"
            >
              {t("common.delete")}
            </Button>
            <Button
              data-testid={HookDetailScreenTestId.Save}
              disabled={!form.canSave(false)}
              icon="check"
              intent="primary"
              loading={updateHook.isPending}
              onClick={() =>
                updateHook.mutate(
                  { params: { id: hook.id }, body: patch },
                  { onSuccess: () => markSaved(patch) },
                )
              }
              size="sm"
            >
              {t("common.save")}
            </Button>
          </>
        }
        breadcrumb={[
          { label: t("registries.title"), href: "/system/registries/hooks" as Route },
          { label: name },
        ]}
        description={hook.desc}
        eyebrow={t("registries.detail.eyebrowHook", { event: hook.event })}
        icon="bolt"
        saveState={saveState}
        side={
          <>
            <RegistryUsagePanel kind="hooks" usage={hook.usage} />
            <RegistryConnectedPanel id={hook.id} kind="hooks" />
            <RegistryOriginPanel
              rows={[
                { label: t("registries.detail.identifier"), value: hook.id, mono: true },
                { label: t("hooks.commandLabel"), value: hook.command, mono: true },
              ]}
            />
          </>
        }
        status={
          <Stack align="center" direction="row" gap="75">
            <StatusDot tone={hook.enabled ? "done" : "idle"} />
            <Typography type="bodySm" variant="secondary">
              {hook.enabled ? t("registries.status.enabled") : t("registries.status.disabled")}
            </Typography>
          </Stack>
        }
        tags={
          <>
            {hook.matcher ? (
              <Tag mono>{t("registries.detail.matcher", { matcher: hook.matcher })}</Tag>
            ) : null}
            {hook.timeout ? (
              <Tag mono>{t("registries.detail.timeout", { seconds: hook.timeout })}</Tag>
            ) : null}
          </>
        }
        title={name}
      >
        {/* A 401 on the deferred delete surfaces in the toast: the page is gone by then. */}
        {isOperatorTokenError(updateHook.error) && <OperatorTokenNotice />}
        <Panel header={t("hooks.detailPanel")} padding="200">
          <HookFormFields idLocked form={form} />
        </Panel>
      </DetailLayout>
    </>
  );
}
