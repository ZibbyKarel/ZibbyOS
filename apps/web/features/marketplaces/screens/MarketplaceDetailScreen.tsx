"use client";

import type { Route } from "next";
import { useState } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Alert,
  Button,
  Container,
  EntityHeader,
  Monogram,
  Panel,
  Progress,
  Stack,
  type SubNavLinkComponent,
  Tag,
  TextLink,
  Typography,
} from "@zibby/design-system";
import type { MarketplaceDetail } from "@zibby/contracts";
import { ConfirmDeleteDialog } from "../../../components/ConfirmDeleteDialog/ConfirmDeleteDialog";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { PageBreadcrumb } from "../../../components/layout/PageBreadcrumb";
import { PageContainer } from "../../../components/PageContainer/PageContainer";
import { apiErrorMessage } from "../../../state/apiErrorMessage";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { OperatorTokenNotice } from "../../ai-providers";
import { RECIPES_SETTINGS_HREF } from "../../system/components/RecipesStatusChip";
import { MarketplacePluginTable } from "../components/MarketplacePluginTable";
import {
  useInstallAllPluginsMutation,
  useInstallPluginMutation,
  useRemoveMarketplaceMutation,
  useUninstallPluginMutation,
  useUpdateMarketplaceMutation,
} from "../mutations";
import { useMarketplaceQuery } from "../queries";

/** Web URL of a marketplace source: an http(s) URL as-is, a GitHub `owner/repo` shorthand
 *  expanded; a local path or other remote has none. */
export function sourceHref(source: string): string | undefined {
  if (/^https?:\/\//.test(source)) return source;
  if (/^[\w.-]+\/[\w.-]+$/.test(source)) return `https://github.com/${source}`;
  return undefined;
}

export enum MarketplaceDetailScreenTestId {
  Update = "marketplace-detail-update",
  InstallAll = "marketplace-detail-install-all",
  Remove = "marketplace-detail-remove",
  Mode = "marketplace-detail-mode",
  Source = "marketplace-detail-source",
  Error = "marketplace-detail-error",
  System = "marketplace-detail-system",
  SystemLink = "marketplace-detail-system-link",
  SystemError = "marketplace-detail-system-error",
}

export interface MarketplaceDetailScreenProps {
  marketplaceId: string;
}

/** `/workforce/marketplaces/:id` — plugins of one marketplace with install controls. */
export function MarketplaceDetailScreen({ marketplaceId }: MarketplaceDetailScreenProps) {
  const query = useMarketplaceQuery(marketplaceId);
  if (query.isError) return <QueryError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <QueryLoading />;
  if (!query.data) return null;
  return <MarketplaceDetail marketplace={query.data} />;
}

function MarketplaceDetail({ marketplace }: { marketplace: MarketplaceDetail }) {
  const t = useTranslations("marketplaces");
  const tc = useTranslations("common");
  const router = useRouter();
  const update = useUpdateMarketplaceMutation();
  const installAll = useInstallAllPluginsMutation();
  const install = useInstallPluginMutation();
  const uninstall = useUninstallPluginMutation();
  const remove = useRemoveMarketplaceMutation();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const href = sourceHref(marketplace.source);
  // The alert reflects only the most recently started action, never a stale failure.
  const mutations = { update, installAll, install, uninstall, remove };
  const [last, setLast] = useState<keyof typeof mutations>();

  const id = marketplace.id;
  const busy =
    update.isPending ||
    installAll.isPending ||
    install.isPending ||
    uninstall.isPending ||
    remove.isPending;
  const lastMutation = last ? mutations[last] : undefined;
  const total = marketplace.plugins.length;
  const installed = marketplace.plugins.filter((p) => p.installed).length;
  const failure = lastMutation?.isError ? lastMutation.error : undefined;

  return (
    <Container padding={["300", "350"]}>
      <PageContainer>
        <Stack gap="250">
          <PageBreadcrumb
            items={[
              { label: t("breadcrumb"), href: "/workforce/marketplaces" as Route },
              { label: id },
            ]}
            linkComponent={Link as SubNavLinkComponent}
          />

          <EntityHeader
            actions={
              <Stack align="center" direction="row" gap="100">
                <Button
                  data-testid={MarketplaceDetailScreenTestId.Update}
                  disabled={busy}
                  icon="retry"
                  intent="ghost"
                  loading={update.isPending}
                  onClick={() => {
                    setLast("update");
                    update.mutate({ params: { id } });
                  }}
                  size="sm"
                >
                  {t("update")}
                </Button>
                {total > 0 && (
                  <Button
                    data-testid={MarketplaceDetailScreenTestId.InstallAll}
                    disabled={busy}
                    icon="plus"
                    intent="primary"
                    loading={installAll.isPending}
                    onClick={() => {
                      setLast("installAll");
                      installAll.mutate({ params: { id } });
                    }}
                    size="sm"
                  >
                    {t("installAll")}
                  </Button>
                )}
                {!marketplace.system && (
                  <Button
                    data-testid={MarketplaceDetailScreenTestId.Remove}
                    disabled={busy}
                    icon="trash"
                    intent="danger"
                    onClick={() => setConfirmRemove(true)}
                    size="sm"
                  >
                    {t("remove")}
                  </Button>
                )}
              </Stack>
            }
            eyebrow={
              <>
                <Tag>{t("kind")}</Tag>
                <Tag data-testid={MarketplaceDetailScreenTestId.Mode}>
                  {marketplace.devMode ? t("modeDev") : t("modeNormal")}
                </Tag>
                {marketplace.system && (
                  <Tag data-testid={MarketplaceDetailScreenTestId.System} tone="warn">
                    {t("systemBadge")}
                  </Tag>
                )}
              </>
            }
            lede={
              href ? (
                <TextLink
                  data-testid={MarketplaceDetailScreenTestId.Source}
                  href={href}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <Typography mono as="span" type="note" variant="secondary">
                    {marketplace.source}
                  </Typography>
                </TextLink>
              ) : (
                <Typography
                  mono
                  as="span"
                  data-testid={MarketplaceDetailScreenTestId.Source}
                  type="note"
                  variant="secondary"
                >
                  {marketplace.source}
                </Typography>
              )
            }
            mark={<Monogram name={id} size="lg" />}
            summary={
              total > 0 ? (
                <Stack gap="75">
                  <Typography as="span" type="note" variant="secondary">
                    {t("installedOf", { installed, total })}
                  </Typography>
                  <Container width="240px">
                    <Progress height="25" tone="ink" value={(installed / total) * 100} />
                  </Container>
                </Stack>
              ) : undefined
            }
            title={id}
            variant="project"
          />

          {marketplace.system && (
            <Alert severity="info">
              <Stack align="start" gap="100">
                <Typography size="sm" type="note">
                  {t("systemNote")}
                </Typography>
                <TextLink
                  data-testid={MarketplaceDetailScreenTestId.SystemLink}
                  href={RECIPES_SETTINGS_HREF}
                  linkComponent={Link as SubNavLinkComponent}
                >
                  {t("systemSettings")}
                </TextLink>
              </Stack>
            </Alert>
          )}
          {marketplace.system?.error && (
            <Alert data-testid={MarketplaceDetailScreenTestId.SystemError} severity="error">
              {t("systemError", { error: marketplace.system.error })}
            </Alert>
          )}

          {failure !== undefined && isOperatorTokenError(failure) && <OperatorTokenNotice />}
          {failure !== undefined && !isOperatorTokenError(failure) && (
            <Alert data-testid={MarketplaceDetailScreenTestId.Error} severity="error">
              {apiErrorMessage(failure) ?? t("actionFailed")}
            </Alert>
          )}

          <Panel header={t("plugins")}>
            {total === 0 ? (
              <Container padding="200">
                <Typography type="note" variant="secondary">
                  {t("noPlugins")}
                </Typography>
              </Container>
            ) : (
              <MarketplacePluginTable
                locked={!!marketplace.system}
                onInstall={(name) => {
                  setLast("install");
                  install.mutate({ params: { id, plugin: name } });
                }}
                onUninstall={(name) => {
                  setLast("uninstall");
                  uninstall.mutate({ params: { id, plugin: name } });
                }}
                pending={busy}
                plugins={marketplace.plugins}
              />
            )}
          </Panel>
        </Stack>
      </PageContainer>

      {confirmRemove && (
        <ConfirmDeleteDialog
          body={t("removeBody", { name: id })}
          cancelLabel={tc("cancel")}
          confirmLabel={t("remove")}
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => {
            setLast("remove");
            remove.mutate(
              { params: { id } },
              {
                onSuccess: () => router.push("/workforce/marketplaces" as Route),
                // Close so the page's operator-token notice is visible.
                onError: (e) => isOperatorTokenError(e) && setConfirmRemove(false),
              },
            );
          }}
          pending={remove.isPending}
          title={t("removeTitle")}
        />
      )}
    </Container>
  );
}
