"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { DetailTable, Panel, Stack, Tag, Typography } from "@zibby/design-system";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { useRegistryBindingsQuery } from "../queries";
import type { RegistryKindParam } from "../registryKinds";

export enum RegistryDetailSideTestId {
  Connected = "registry-detail-connected",
  Origin = "registry-detail-origin",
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
