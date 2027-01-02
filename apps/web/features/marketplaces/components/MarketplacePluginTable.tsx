"use client";

import { useTranslations } from "next-intl";
import {
  Button,
  DataTable,
  type DataTableColumn,
  Monogram,
  Stack,
  StatusDot,
  Tag,
  Typography,
} from "@zibby/design-system";
import type { MarketplacePlugin } from "@zibby/contracts";

export enum MarketplacePluginTableTestId {
  Install = "marketplace-plugin-install",
  Uninstall = "marketplace-plugin-uninstall",
  Installed = "marketplace-plugin-installed",
  Linked = "marketplace-plugin-linked",
  Hooks = "marketplace-plugin-hooks",
  Update = "marketplace-plugin-update",
}

/** An installed plugin whose marketplace now offers a different version (both known). */
export function hasUpdate(p: Pick<MarketplacePlugin, "version" | "installedVersion">): boolean {
  return Boolean(p.version && p.installedVersion && p.version !== p.installedVersion);
}

export interface MarketplacePluginTableProps {
  plugins: MarketplacePlugin[];
  pending: boolean;
  /** The system marketplace: installed plugins cannot be uninstalled. */
  locked?: boolean;
  onInstall: (plugin: string) => void;
  onUninstall: (plugin: string) => void;
}

/** Mono count, `—` (dim) for zero. */
function Count({ n }: { n: number }) {
  return (
    <Typography mono type="note" variant={n > 0 ? "primary" : "tertiary"}>
      {n > 0 ? n : "—"}
    </Typography>
  );
}

/** The plugins of one marketplace as one table: identity, component counts, state as dot +
 *  word and the one install/uninstall action per row. */
export function MarketplacePluginTable({
  plugins,
  pending,
  locked,
  onInstall,
  onUninstall,
}: MarketplacePluginTableProps) {
  const t = useTranslations("marketplaces");
  const columns: DataTableColumn<MarketplacePlugin>[] = [
    {
      key: "name",
      label: t("plugin"),
      width: "flex",
      render: (p) => (
        <Stack align="center" direction="row" gap="100">
          <Monogram name={p.name} size="sm" />
          <Stack gap="0">
            <Stack wrap align="center" direction="row" gap="75">
              <Typography mono type="note" weight="medium">
                {p.name}
              </Typography>
              {p.version && (
                <Typography mono type="label" variant="tertiary">
                  {t("version", { version: p.version })}
                </Typography>
              )}
              {hasUpdate(p) && (
                <Tag mono data-testid={MarketplacePluginTableTestId.Update} tone="thinking">
                  {t("updateTo", { version: p.version ?? "" })}
                </Tag>
              )}
              {p.linked && (
                <Tag data-testid={MarketplacePluginTableTestId.Linked} tone="thinking">
                  {t("linked")}
                </Tag>
              )}
            </Stack>
            {p.description && (
              <Typography truncate type="label" variant="tertiary">
                {p.description}
              </Typography>
            )}
          </Stack>
        </Stack>
      ),
    },
    {
      key: "skills",
      label: t("skills"),
      width: "xs",
      align: "right",
      render: (p) => <Count n={p.skills.length} />,
    },
    {
      key: "agents",
      label: t("agents"),
      width: "xs",
      align: "right",
      render: (p) => <Count n={p.agents.length} />,
    },
    {
      key: "commands",
      label: t("commands"),
      width: "xs",
      align: "right",
      render: (p) => <Count n={p.commands.length} />,
    },
    {
      key: "hooks",
      label: t("hooks"),
      width: "xs",
      align: "right",
      render: (p) => (
        <span data-testid={MarketplacePluginTableTestId.Hooks}>
          <Typography mono type="note" variant={p.hooks ? "primary" : "tertiary"}>
            {p.hooks ? t("hooksYes") : "—"}
          </Typography>
        </span>
      ),
    },
    {
      key: "mcp",
      label: t("mcp"),
      width: "xs",
      align: "right",
      render: (p) => <Count n={p.mcpServers.length} />,
    },
    {
      key: "state",
      label: t("state"),
      width: "lg",
      render: (p) => (
        <Stack
          align="center"
          data-testid={MarketplacePluginTableTestId.Installed}
          direction="row"
          gap="75"
        >
          <StatusDot tone={p.installed ? "done" : "idle"} />
          <Typography type="note" variant={p.installed ? "primary" : "secondary"}>
            {p.installed ? t("installed") : t("notInstalled")}
          </Typography>
        </Stack>
      ),
    },
    {
      key: "action",
      label: "",
      width: "lg",
      align: "right",
      render: (p) =>
        p.installed ? (
          locked ? null : (
            <Button
              data-testid={MarketplacePluginTableTestId.Uninstall}
              disabled={pending}
              icon="trash"
              intent="ghost"
              onClick={() => onUninstall(p.name)}
              size="sm"
            >
              {t("uninstall")}
            </Button>
          )
        ) : (
          <Button
            data-testid={MarketplacePluginTableTestId.Install}
            disabled={pending}
            icon="plus"
            intent="secondary"
            onClick={() => onInstall(p.name)}
            size="sm"
          >
            {t("install")}
          </Button>
        ),
    },
  ];
  return <DataTable columns={columns} getRowKey={(p) => p.name} rows={plugins} />;
}
