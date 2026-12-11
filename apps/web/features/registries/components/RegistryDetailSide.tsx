"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import type { RegistryUsage } from "@zibby/contracts";
import { DetailTable, Panel, Stack, Tag, Typography } from "@zibby/design-system";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { useRegistryBindingsQuery } from "../queries";
import type { RegistryKindParam } from "../registryKinds";

export enum RegistryDetailSideTestId {
  Connected = "registry-detail-connected",
  Origin = "registry-detail-origin",
  Usage = "registry-detail-usage",
}

/** The department tab a registry kind's "Bound in" tag links to (D-011/O-09) —
 *  `commands` has no dedicated department tab, so its tags render unlinked. */
export const DEPARTMENT_TAB: Partial<Record<RegistryKindParam, string>> = {
  agents: "team",
  skills: "skills",
  mcp: "integrations",
  hooks: "hooks",
};

type BoundKind = "skills" | "mcp" | "hooks" | "commands";

/**
 * "Connected to" side card of a registry detail: the departments that bind the item
 * (from the registry bindings query). Agents / workflows are not in that data yet.
 */
export function RegistryConnectedPanel({ kind, id }: { kind: BoundKind; id: string }) {
  const t = useTranslations("registries");
  const departments = useDepartmentLookup();
  const ids = useRegistryBindingsQuery().data?.[kind]?.[id] ?? [];
  const tab = DEPARTMENT_TAB[kind];
  return (
    <Panel
      data-testid={RegistryDetailSideTestId.Connected}
      header={t("columns.boundIn")}
      padding={["150", "200"]}
    >
      <Stack gap="100">
        <Typography type="label">{t("detail.departments")}</Typography>
        {ids.length === 0 ? (
          <Typography type="bodySm" variant="tertiary">
            {t("detail.nowhere")}
          </Typography>
        ) : (
          <Stack wrap direction="row" gap="50">
            {ids.map((depId) => {
              const dep = departments.get(depId);
              const tag = (
                <Tag key={depId} mono={!dep?.name}>
                  {dep?.name ?? depId}
                </Tag>
              );
              return tab ? (
                <Link href={`/workforce/departments/${depId}/${tab}`} key={depId}>
                  {tag}
                </Link>
              ) : (
                tag
              );
            })}
          </Stack>
        )}
      </Stack>
    </Panel>
  );
}

export interface OriginRow {
  label: string;
  value: string;
  /** Machine data (id, path, hash, command) renders mono. */
  mono?: boolean;
}

/** "Origin" side card: key / value rows, mono for machine data. */
export function RegistryOriginPanel({ rows }: { rows: OriginRow[] }) {
  const t = useTranslations("registries");
  return (
    <Panel
      data-testid={RegistryDetailSideTestId.Origin}
      header={t("detail.origin")}
      padding={["50", "200"]}
    >
      <DetailTable
        rows={rows.map((r) => ({
          cells: [
            r.label,
            r.mono ? (
              <Typography mono truncate type="code">
                {r.value}
              </Typography>
            ) : (
              r.value
            ),
          ],
        }))}
      />
    </Panel>
  );
}

/**
 * The usage line of a hook / command detail (B11), from the `usage` the API counts at the
 * run's dispatch point. Hooks are counted per run started with the hook (the engine fires
 * it, ZibbyOS never sees a firing), hence their own wording. Never a bare 0: an unused
 * entry reads "Not used since <date>". Nothing renders without `usage` (an older API).
 */
export function RegistryUsagePanel({
  kind,
  usage,
}: {
  kind: "hooks" | "commands";
  usage?: RegistryUsage;
}) {
  const t = useTranslations("registries.usage");
  const format = useFormatter();
  // Lazy: Date.now() in render is lint-banned.
  const [now] = useState(() => Date.now());
  if (!usage) return null;
  const since = format.dateTime(new Date(usage.since), { dateStyle: "medium" });
  const line =
    usage.count > 0 && usage.lastUsedAt
      ? t(`used.${kind}`, {
          count: usage.count,
          when: format.relativeTime(
            new Date(usage.lastUsedAt),
            Math.max(now, Date.parse(usage.lastUsedAt)),
          ),
          since,
        })
      : t(`none.${kind}`, { since });
  return (
    <Panel header={t(`title.${kind}`)} padding="200">
      <Typography data-testid={RegistryDetailSideTestId.Usage} type="bodySm" variant="secondary">
        {line}
      </Typography>
    </Panel>
  );
}

/**
 * The list rows' "N×" usage column (B11); placed in `RegistryRow`'s `aside`, hidden on phones.
 * An unused entry shows a dash titled "Not used since <date>", never a bare 0.
 */
export function RegistryUsageCount({
  kind,
  usage,
}: {
  kind: "hooks" | "commands";
  usage?: RegistryUsage;
}) {
  const t = useTranslations("registries.usage");
  const format = useFormatter();
  if (!usage) return null;
  const since = format.dateTime(new Date(usage.since), { dateStyle: "medium" });
  return (
    <Typography
      mono
      data-testid={`${RegistryDetailSideTestId.Usage}-count`}
      size="xs"
      title={
        usage.count > 0 ? t(`column.${kind}`, { count: usage.count }) : t(`none.${kind}`, { since })
      }
      type="note"
      variant="tertiary"
    >
      {usage.count > 0 ? `${usage.count}×` : "–"}
    </Typography>
  );
}
