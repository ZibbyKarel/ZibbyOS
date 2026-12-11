"use client";

import type {
  AiEngineStatus,
  InventoryCatalogEntry,
  InventoryMcpServer,
  InventoryPlugin,
  InventorySkill,
} from "@zibby/contracts";
import {
  Button,
  Container,
  DataTable,
  type DataTableColumn,
  EntityHeader,
  IconTile,
  MetricStrip,
  Panel,
  Stack,
  StatusDot,
  Tag,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";

import { PageContainer } from "../../../components/PageContainer/PageContainer";
import { QueryError } from "../../../components/LoadError/QueryError";
import { useInstallSkillMutation } from "../mutations";
import { useInventoryQuery } from "../queries";
import { useAiEnginesQuery } from "../../ai-providers/queries/useAiEnginesQuery";

export enum InventoryScreenTestId {
  Catalog = "inventory-catalog",
  CatalogRow = "inventory-catalog-row",
  Install = "inventory-install",
  RowError = "inventory-row-error",
  Mcp = "inventory-mcp",
  Skills = "inventory-skills",
  Plugins = "inventory-plugins",
  Engines = "inventory-engines",
  Refresh = "inventory-refresh",
  Empty = "inventory-empty",
}

const STATUS_TONE = {
  "not-installed": "neutral",
  installed: "ok",
  outdated: "warn",
  conflict: "bad",
} as const;

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const body = (error as { body?: unknown }).body;
    if (typeof body === "object" && body !== null) {
      const message = (body as { message?: unknown }).message;
      if (typeof message === "string") return message;
    }
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error);
}

/** One inventory table in a card: sentence-case heading + mono count. */
function Section({
  testId,
  title,
  count,
  children,
}: {
  testId: InventoryScreenTestId;
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <Panel
      data-testid={testId}
      header={title}
      headerEnd={
        count != null ? (
          <Typography mono as="span" type="micro">
            {count}
          </Typography>
        ) : undefined
      }
    >
      {children}
    </Panel>
  );
}

/** Machine data (names, paths, versions) in mono. */
const mono = (v: string | undefined) =>
  v ? (
    <Typography mono truncate as="span" type="code">
      {v}
    </Typography>
  ) : (
    ""
  );

function CatalogSection() {
  const t = useTranslations("inventory");
  const query = useInventoryQuery();
  const install = useInstallSkillMutation();
  const rows = query.data?.catalog ?? [];
  const failedId = install.isError ? install.variables?.params.skillId : undefined;

  const columns: DataTableColumn<InventoryCatalogEntry>[] = [
    { key: "name", label: t("columns.name"), width: "lg", render: (r) => mono(r.name) },
    { key: "desc", label: t("columns.description"), width: "flex", render: (r) => r.desc ?? "" },
    {
      key: "status",
      label: t("columns.status"),
      width: "md",
      render: (r) => <Tag tone={STATUS_TONE[r.status]}>{t(`status.${r.status}`)}</Tag>,
    },
    {
      key: "action",
      label: "",
      width: "xl",
      render: (r) => (
        <Stack data-testid={InventoryScreenTestId.CatalogRow} gap="50">
          {(r.status === "not-installed" || r.status === "outdated") && (
            <Button
              data-testid={InventoryScreenTestId.Install}
              disabled={install.isPending}
              intent="secondary"
              onClick={() => install.mutate({ params: { skillId: r.skillId }, body: {} })}
              size="sm"
            >
              {r.status === "outdated" ? t("update") : t("install")}
            </Button>
          )}
          {r.status === "conflict" && (
            <Typography type="bodySm" variant="secondary">
              {t("conflictHint")}
            </Typography>
          )}
          {failedId === r.skillId && (
            <Typography
              data-testid={InventoryScreenTestId.RowError}
              role="alert"
              size="xs"
              type="note"
            >
              {errorMessage(install.error)}
            </Typography>
          )}
        </Stack>
      ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      empty={<span data-testid={InventoryScreenTestId.Empty}>{t("empty")}</span>}
      getRowKey={(r) => r.skillId}
      loading={query.isPending}
      rows={rows}
    />
  );
}

function McpSection() {
  const t = useTranslations("inventory");
  const query = useInventoryQuery();
  const rows = query.data?.mcp ?? [];
  const columns: DataTableColumn<InventoryMcpServer>[] = [
    { key: "name", label: t("columns.name"), width: "lg", render: (r) => mono(r.name) },
    { key: "scope", label: t("columns.scope"), width: "sm", render: (r) => r.scope },
    {
      key: "transport",
      label: t("columns.transport"),
      width: "sm",
      render: (r) => mono(r.transport),
    },
    { key: "target", label: t("columns.target"), width: "flex", render: (r) => mono(r.target) },
    { key: "plugin", label: t("columns.plugin"), width: "md", render: (r) => r.plugin ?? "" },
  ];
  return (
    <DataTable
      columns={columns}
      empty={<span data-testid={InventoryScreenTestId.Empty}>{t("empty")}</span>}
      getRowKey={(r) => `${r.scope}:${r.plugin ?? ""}:${r.name}`}
      loading={query.isPending}
      rows={rows}
    />
  );
}

function SkillsSection() {
  const t = useTranslations("inventory");
  const query = useInventoryQuery();
  const rows = query.data?.skills ?? [];
  const columns: DataTableColumn<InventorySkill>[] = [
    {
      key: "name",
      label: t("columns.name"),
      width: "lg",
      render: (r) => (
        <Stack align="center" direction="row" gap="75">
          {mono(r.name)}
          {r.zibbyManaged && <Tag tone="neutral">ZIBBY</Tag>}
        </Stack>
      ),
    },
    {
      key: "desc",
      label: t("columns.description"),
      width: "flex",
      render: (r) => r.description ?? "",
    },
    {
      key: "source",
      label: t("columns.source"),
      width: "md",
      render: (r) =>
        r.source === "plugin" && r.plugin
          ? `${t("source.plugin")}: ${r.plugin}`
          : t(`source.${r.source}`),
    },
  ];
  return (
    <DataTable
      columns={columns}
      empty={<span data-testid={InventoryScreenTestId.Empty}>{t("empty")}</span>}
      getRowKey={(r) => `${r.source}:${r.plugin ?? ""}:${r.id}`}
      loading={query.isPending}
      rows={rows}
    />
  );
}

function PluginsSection() {
  const t = useTranslations("inventory");
  const query = useInventoryQuery();
  const rows = query.data?.plugins ?? [];
  const columns: DataTableColumn<InventoryPlugin>[] = [
    { key: "id", label: t("columns.name"), width: "lg", render: (r) => mono(r.id) },
    { key: "version", label: t("columns.version"), width: "sm", render: (r) => mono(r.version) },
    {
      key: "enabled",
      label: t("columns.status"),
      width: "sm",
      render: (r) => (
        <Stack align="center" direction="row" gap="75">
          <StatusDot tone={r.enabled ? "done" : "idle"} />
          {r.enabled ? t("enabled") : t("disabled")}
        </Stack>
      ),
    },
    {
      key: "counts",
      label: t("columns.counts"),
      width: "md",
      render: (r) => t("counts", { skills: r.skillCount, mcp: r.mcpCount }),
    },
  ];
  return (
    <DataTable
      columns={columns}
      empty={<span data-testid={InventoryScreenTestId.Empty}>{t("empty")}</span>}
      getRowKey={(r) => r.id}
      loading={query.isPending}
      rows={rows}
    />
  );
}

/** The run engines' CLIs (`GET /api/ai-providers/engines`): version, binary path, found or not. */
function EnginesSection({ engines }: { engines: AiEngineStatus[] }) {
  const t = useTranslations("inventory");
  const columns: DataTableColumn<AiEngineStatus>[] = [
    { key: "id", label: t("columns.name"), width: "md", render: (r) => mono(r.id) },
    { key: "version", label: t("columns.version"), width: "md", render: (r) => mono(r.version) },
    { key: "path", label: t("columns.path"), width: "flex", render: (r) => mono(r.path) },
    {
      key: "available",
      label: t("columns.status"),
      width: "sm",
      render: (r) => (
        <Stack align="center" direction="row" gap="75">
          <StatusDot tone={r.available ? "done" : "error"} />
          {r.available ? t("engineFound") : t("engineMissing")}
        </Stack>
      ),
    },
  ];
  return <DataTable columns={columns} empty={t("empty")} getRowKey={(r) => r.id} rows={engines} />;
}

/** `/system/inventory` — what Claude Code has on this machine plus the ZIBBY skill catalog. */
export function InventoryScreen() {
  const t = useTranslations("inventory");
  const query = useInventoryQuery();
  const enginesQuery = useAiEnginesQuery();
  const engines = enginesQuery.data?.engines ?? [];
  const data = query.data;
  return (
    <Container padding={["0", "350", "400", "350"]}>
      <PageContainer>
        <Stack gap="250">
          <EntityHeader
            aside={
              <Button
                data-testid={InventoryScreenTestId.Refresh}
                icon="refresh"
                intent="secondary"
                loading={query.isFetching}
                onClick={() => {
                  void query.refetch();
                  void enginesQuery.refetch();
                }}
                size="sm"
              >
                {t("refresh")}
              </Button>
            }
            mark={<IconTile glyph="server" radius="default" size="lg" tone="neutral" />}
            title={t("title")}
            variant="detail"
          />
          {query.isError ? (
            <QueryError onRetry={() => void query.refetch()} />
          ) : (
            <>
              {data ? (
                <MetricStrip
                  items={[
                    { id: "catalog", label: t("sections.catalog"), value: data.catalog.length },
                    { id: "mcp", label: t("sections.mcp"), value: data.mcp.length },
                    { id: "skills", label: t("sections.skills"), value: data.skills.length },
                    { id: "plugins", label: t("sections.plugins"), value: data.plugins.length },
                  ]}
                />
              ) : null}
              {/* Only once the engine readout is in — no placeholder table without data. */}
              {enginesQuery.data && (
                <Section
                  count={engines.length}
                  testId={InventoryScreenTestId.Engines}
                  title={t("sections.engines")}
                >
                  <EnginesSection engines={engines} />
                </Section>
              )}
              <Section
                count={data?.catalog.length}
                testId={InventoryScreenTestId.Catalog}
                title={t("sections.catalog")}
              >
                <CatalogSection />
              </Section>
              <Section
                count={data?.mcp.length}
                testId={InventoryScreenTestId.Mcp}
                title={t("sections.mcp")}
              >
                <McpSection />
              </Section>
              <Section
                count={data?.skills.length}
                testId={InventoryScreenTestId.Skills}
                title={t("sections.skills")}
              >
                <SkillsSection />
              </Section>
              <Section
                count={data?.plugins.length}
                testId={InventoryScreenTestId.Plugins}
                title={t("sections.plugins")}
              >
                <PluginsSection />
              </Section>
            </>
          )}
        </Stack>
      </PageContainer>
    </Container>
  );
}
