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
import type { McpServerDetail } from "@zibby/contracts";
import { QueryError } from "../../components/LoadError/QueryError";
import { QueryLoading } from "../../components/LoadingState/QueryLoading";
import { McpServerFormFields, useMcpFormState } from "./components/McpServerFormFields";
import { McpHealthPanels } from "./components/McpHealthPanels";
import {
  useDeleteMcpServerMutation,
  useProbeMcpServerMutation,
  useSetMcpCredentialsMutation,
  useUpdateMcpServerMutation,
} from "./mutations";
import { useMcpServerQuery } from "./queries";
import { isOperatorTokenError } from "../../state/operatorToken";
import { OperatorTokenNotice } from "../ai-providers";

export enum McpDetailScreenTestId {
  Save = "mcp-detail-save",
  Delete = "mcp-detail-delete",
}

export interface McpDetailScreenProps {
  serverId: string;
}

/**
 * The `/mcp/:id` detail page (N4e, on the N4c template) — the card's Configure
 * action NAVIGATES here, the page IS the edit surface (the same
 * {@link McpServerFormFields} the create dialog renders; id + transport locked)
 * and Save/Delete sit top-right; delete asks in a confirm dialog (it used to
 * fire unconfirmed from inside the edit dialog). A freshly entered auth token
 * still rides out-of-band through the separate credentials mutation. Health + Tools
 * come from the last probe, run only by the operator's "Check now".
 */
export function DetailScreen({ serverId }: McpDetailScreenProps) {
  const query = useMcpServerQuery(serverId);
  if (query.isError) return <QueryError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <QueryLoading />;
  if (!query.data) return null;
  // The form captures its defaults at mount — key by server so a different id remounts.
  return <McpServerEditor key={query.data.id} server={query.data} />;
}

function McpServerEditor({ server }: { server: McpServerDetail }) {
  const t = useTranslations();
  const router = useRouter();
  const updateServer = useUpdateMcpServerMutation();
  const deleteServer = useDeleteMcpServerMutation();
  const setCredentials = useSetMcpCredentialsMutation();
  const probe = useProbeMcpServerMutation();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const form = useMcpFormState(server);

  const name = server.name ?? server.id;

  // The fresh token is part of "unsaved" (kept in memory only, never rendered).
  const draft = { patch: form.buildPatch(), token: form.newAuthToken() };
  const { saveState, markSaved } = useDetailSaveState(draft, updateServer.isPending);

  const save = () => {
    updateServer.mutate(
      { params: { id: server.id }, body: draft.patch },
      {
        onSuccess: () => {
          markSaved(draft);
          const token = form.newAuthToken();
          if (token)
            setCredentials.mutate({ params: { id: server.id }, body: { authToken: token } });
        },
      },
    );
  };

  return (
    <>
      <DetailLayout
        actions={
          <>
            <Button
              data-testid={McpDetailScreenTestId.Delete}
              icon="trash"
              intent="danger"
              onClick={() => setConfirmDelete(true)}
              size="sm"
            >
              {t("common.delete")}
            </Button>
            <Button
              data-testid={McpDetailScreenTestId.Save}
              disabled={!form.canSave(false)}
              icon="check"
              intent="primary"
              loading={updateServer.isPending}
              onClick={save}
              size="sm"
            >
              {t("common.save")}
            </Button>
          </>
        }
        breadcrumb={[
          { label: t("registries.title"), href: "/system/registries/mcp" as Route },
          { label: name },
        ]}
        description={server.desc}
        eyebrow={t("registries.detail.eyebrowMcp", { transport: server.type })}
        icon="server"
        saveState={saveState}
        side={
          <>
            <RegistryConnectedPanel id={server.id} kind="mcp" />
            <RegistryOriginPanel
              rows={[
                { label: t("registries.detail.identifier"), value: server.id, mono: true },
                ...(server.command
                  ? [{ label: t("mcp.commandLabel"), value: server.command, mono: true }]
                  : []),
                ...(server.url
                  ? [{ label: t("mcp.urlLabel"), value: server.url, mono: true }]
                  : []),
              ]}
            />
          </>
        }
        status={
          <Stack align="center" direction="row" gap="75">
            <StatusDot tone={server.enabled ? "done" : "idle"} />
            <Typography type="bodySm" variant="secondary">
              {server.enabled ? t("registries.status.enabled") : t("registries.status.disabled")}
            </Typography>
          </Stack>
        }
        tags={
          <>
            <Tag mono>{server.type}</Tag>
            {server.command ? <Tag mono>{server.command}</Tag> : null}
          </>
        }
        title={name}
      >
        {[updateServer, deleteServer, setCredentials, probe].some((m) =>
          isOperatorTokenError(m.error),
        ) && <OperatorTokenNotice />}
        <Panel header={t("mcp.detailPanel")} padding="200">
          <McpServerFormFields idLocked form={form} hasCredentials={server.hasCredentials} />
        </Panel>
        <McpHealthPanels
          lastProbe={server.lastProbe}
          onCheck={() => probe.mutate({ params: { id: server.id } })}
          pending={probe.isPending}
        />
      </DetailLayout>
      {confirmDelete && (
        <ConfirmDeleteDialog
          body={t("mcp.deleteBody", { name })}
          cancelLabel={t("common.cancel")}
          confirmLabel={t("common.delete")}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() =>
            deleteServer.mutate(
              { params: { id: server.id } },
              {
                onSuccess: () => router.push("/system/registries/mcp"),
                // Close so the page's operator-token notice is visible.
                onError: (e) => isOperatorTokenError(e) && setConfirmDelete(false),
              },
            )
          }
          pending={deleteServer.isPending}
          title={t("mcp.deleteTitle")}
        />
      )}
    </>
  );
}
