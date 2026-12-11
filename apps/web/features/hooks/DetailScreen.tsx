"use client";

import type { Route } from "next";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button, Panel, Stack, StatusDot, Tag, Typography } from "@zibby/design-system";
import { DetailLayout } from "../../components/DetailLayout/DetailLayout";
import { useDetailSaveState } from "../../components/DetailLayout/saveState";
import {
  RegistryConnectedPanel,
  RegistryOriginPanel,
} from "../registries/components/RegistryDetailSide";
import { ConfirmDeleteDialog } from "../../components/ConfirmDeleteDialog/ConfirmDeleteDialog";
import type { Hook } from "@zibby/contracts";
import { QueryError } from "../../components/LoadError/QueryError";
import { QueryLoading } from "../../components/LoadingState/QueryLoading";
import { HookFormFields, useHookFormState } from "./components/HookFormFields";
import { useDeleteHookMutation, useUpdateHookMutation } from "./mutations";
import { useHookQuery } from "./queries";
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
 * sit top-right; delete asks in a confirm dialog (it used to fire unconfirmed
 * from inside the edit dialog).
 */
export function DetailScreen({ hookId }: HookDetailScreenProps) {
  const query = useHookQuery(hookId);
  if (query.isError) return <QueryError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <QueryLoading />;
  if (!query.data) return null;
  // The form captures its defaults at mount — key by hook so a different id remounts.
  return <HookEditor hook={query.data} key={query.data.id} />;
}

function HookEditor({ hook }: { hook: Hook }) {
  const t = useTranslations();
  const router = useRouter();
  const updateHook = useUpdateHookMutation();
  const deleteHook = useDeleteHookMutation();
  const [confirmDelete, setConfirmDelete] = useState(false);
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
              onClick={() => setConfirmDelete(true)}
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
        {(isOperatorTokenError(updateHook.error) || isOperatorTokenError(deleteHook.error)) && (
          <OperatorTokenNotice />
        )}
        <Panel header={t("hooks.detailPanel")} padding="200">
          <HookFormFields idLocked form={form} />
        </Panel>
      </DetailLayout>
      {confirmDelete && (
        <ConfirmDeleteDialog
          body={t("hooks.deleteBody", { name })}
          cancelLabel={t("common.cancel")}
          confirmLabel={t("common.delete")}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() =>
            deleteHook.mutate(
              { params: { id: hook.id } },
              {
                onSuccess: () => router.push("/system/registries/hooks"),
                // Close so the page's operator-token notice is visible.
                onError: (e) => isOperatorTokenError(e) && setConfirmDelete(false),
              },
            )
          }
          pending={deleteHook.isPending}
          title={t("hooks.deleteTitle")}
        />
      )}
    </>
  );
}
