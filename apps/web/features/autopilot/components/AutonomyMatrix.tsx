"use client";

import { type AutomationKey, type AutopilotAutomation, NO_AUTOMATION } from "@zibby/contracts";
import {
  Button,
  type IconName,
  IconTile,
  LaneCell,
  LaneChip,
  LaneHead,
  LaneMatrix,
  type LaneMatrixRow,
  Row,
  Stack,
  Typography,
  ZibbyOrb,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  AUTOMATION_KEYS,
  type AutonomyScope,
  COLUMNS,
  type Column,
  effectiveByNode,
  hasOverride,
  inColumn,
  inheritAll,
  manualKeys,
  overrideOf,
  setLevel,
  toggledLevel,
  visibleScopes,
} from "../autonomy";

export enum AutonomyMatrixTestId {
  Root = "autonomy-matrix",
  /** Suffixed with `-<scope node>-<capability>-<column>`. */
  Chip = "autonomy-matrix-chip",
  Expand = "autonomy-matrix-expand",
  /** Suffixed with the scope node: "Pod: Firma › Tým" on a row shown through collapsed ancestors. */
  Path = "autonomy-matrix-path",
  InheritAll = "autonomy-matrix-inherit-all",
  /** Suffixed with the scope node: the "Ručně: …" line. */
  Manual = "autonomy-matrix-manual",
}

interface MatrixRow {
  scope: AutonomyScope;
  nested: boolean;
  childCount: number;
  open: boolean;
  /** Ancestor names, set only when the row shows through collapsed ancestors (it differs). */
  via: string | null;
}

export interface AutonomyMatrixProps {
  scopes: AutonomyScope[];
  automation: AutopilotAutomation;
  /** Zibby is paused: the cells are hatched (the settings stay, nothing runs). */
  paused: boolean;
  /** Apply the next tree; `message` is the toast text. */
  onChange: (next: AutopilotAutomation, message: string) => void;
}

/**
 * The levels table: rows = companies and (collapsible) teams and projects; two additive columns,
 * Poloautomat and Automat. Every cell lists all capabilities as toggle chips (on = colour + ✓,
 * off = outline + "+"); a dot marks an exception against the parent row. Setting a capability back
 * to what the parent has removes the exception.
 */
export function AutonomyMatrix({ scopes, automation, paused, onChange }: AutonomyMatrixProps) {
  const t = useTranslations("autopilot");
  // Everything starts collapsed; a nested row that differs from its parent shows anyway.
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const eff = effectiveByNode(automation, scopes);
  const byNode = new Map(scopes.map((s) => [s.node, s]));
  const parentOf = (scope: AutonomyScope) => (scope.parent ? byNode.get(scope.parent) : undefined);
  const name = (scope: AutonomyScope) => scope.label;

  const rows: MatrixRow[] = visibleScopes(scopes, eff, open).map(({ scope, path, viaDiff }) => ({
    scope,
    nested: path.length > 0,
    childCount: scope.kind === "company" ? scopes.filter((s) => s.parent === scope.node).length : 0,
    open: !!open[scope.node],
    via: viaDiff ? path.map(name).join(" › ") : null,
  }));

  const toggle = (scope: AutonomyScope, key: AutomationKey, column: Column) => {
    const parent = parentOf(scope);
    const level = eff[scope.node]?.[key] ?? "manual";
    const next = toggledLevel(level, column);
    const nextTree = setLevel(
      automation,
      scope,
      (parent ? eff[parent.node] : undefined) ?? NO_AUTOMATION,
      key,
      next,
    );
    const inherits = overrideOf(nextTree, scope)?.[key] === undefined;
    const note =
      column === "semi" && level === "auto" && next === "manual"
        ? t("toastAlsoAutoOff")
        : column === "auto" && level === "manual" && next === "auto"
          ? t("toastAlsoSemiOn")
          : "";
    onChange(
      nextTree,
      `${t(key)} · ${name(scope)} → ${t(`level_${next}`)}${note}${inherits ? ` ${t("toastInheritsAgain")}` : ""}`,
    );
  };

  const cell = (scope: AutonomyScope, column: Column) => {
    const parent = parentOf(scope);
    return (
      <LaneCell
        aria-label={t("cellLabel", { column: t(`col_${column}`), scope: name(scope) })}
        capped={paused}
        key={column}
        role="group"
      >
        {AUTOMATION_KEYS.map((key) => {
          const level = eff[scope.node]?.[key] ?? "manual";
          const own = overrideOf(automation, scope)?.[key] !== undefined;
          const parentName = parent ? name(parent) : "";
          return (
            <LaneChip
              aria-label={
                own
                  ? parent
                    ? t("chipExceptionAria", { cap: t(key), parent: parentName })
                    : t("chipExceptionRootAria", { cap: t(key) })
                  : t(key)
              }
              data-testid={`${AutonomyMatrixTestId.Chip}-${scope.node}-${key}-${column}`}
              key={key}
              onClick={() => toggle(scope, key, column)}
              own={own}
              pressed={inColumn(level, column)}
              title={
                own
                  ? parent
                    ? t("chipExceptionTitle", { parent: parentName })
                    : t("chipExceptionRootTitle")
                  : parent
                    ? t("chipSameTitle", { parent: parentName })
                    : undefined
              }
              tone={column}
            >
              {t(key)}
            </LaneChip>
          );
        })}
      </LaneCell>
    );
  };

  /** The show-all control: the last nested line under a company. */
  const expandControl = ({ scope, childCount, open }: MatrixRow): LaneMatrixRow => ({
    key: `${scope.node}-expand`,
    kind: "control",
    header: (
      <Button
        aria-expanded={open}
        aria-label={`${open ? t("collapse") : t("expand")}: ${scope.label}`}
        data-testid={`${AutonomyMatrixTestId.Expand}-${scope.node}`}
        icon="chevron"
        intent="ghost"
        onClick={() => setOpen((o) => ({ ...o, [scope.node]: !open }))}
        size="sm"
      >
        {open ? t("collapse") : `${t("expand")} (${t("placesCount", { count: childCount })})`}
      </Button>
    ),
  });

  const rowHeader = ({ scope, via }: MatrixRow) => {
    const parent = parentOf(scope);
    const own = hasOverride(overrideOf(automation, scope));
    const manual = manualKeys(eff[scope.node] ?? NO_AUTOMATION);
    const glyph: IconName =
      scope.kind === "company" ? "building" : scope.kind === "project" ? "portfolio" : "users";
    const kind =
      scope.kind === "company"
        ? t("companyKind")
        : t(scope.kind === "project" ? "projectKind" : "teamKind", {
            company: scope.companyName ?? "",
          });
    return (
      <Row align="start" gap="100">
        <IconTile glyph={glyph} size="sm" tone="neutral" />
        <Stack gap="25">
          <Typography type="label" variant="primary">
            {name(scope)}
          </Typography>
          <Typography size="xs" type="note" variant="tertiary">
            {own
              ? t("rowOwn", { kind })
              : parent
                ? t("rowInherits", { kind, parent: name(parent) })
                : t("rowInheritsRoot", { kind })}
          </Typography>
          {via ? (
            <Typography
              data-testid={`${AutonomyMatrixTestId.Path}-${scope.node}`}
              size="xs"
              type="note"
              variant="secondary"
            >
              {t("underPath", { path: via })}
            </Typography>
          ) : null}
          {manual.length > 0 ? (
            <Typography
              data-testid={`${AutonomyMatrixTestId.Manual}-${scope.node}`}
              size="xs"
              type="note"
              variant="secondary"
            >
              {manual.length === AUTOMATION_KEYS.length
                ? t("manualAll")
                : t("manualList", { list: manual.map((k) => t(k)).join(", ") })}
            </Typography>
          ) : null}
          {own ? (
            <Row wrap gap="50">
              <Button
                data-testid={`${AutonomyMatrixTestId.InheritAll}-${scope.node}`}
                icon="retry"
                intent="ghost"
                onClick={() =>
                  onChange(
                    inheritAll(automation, scope),
                    parent
                      ? t("toastInheritAll", { scope: name(scope), parent: name(parent) })
                      : t("toastInheritAllRoot", { scope: name(scope) }),
                  )
                }
                size="sm"
                title={
                  parent ? t("inheritAllTitle", { parent: name(parent) }) : t("inheritAllRootTitle")
                }
              >
                {t("inheritAll")}
              </Button>
            </Row>
          ) : null}
        </Stack>
      </Row>
    );
  };

  // Each company's nested rows end with its show-all control; without one the last row ends the rail.
  const matrixRows = rows.flatMap((r, i): LaneMatrixRow[] => {
    const group = rows
      .slice(0, i + 1)
      .reverse()
      .find((p) => !p.nested);
    const control = group && group.childCount > 0 && !rows[i + 1]?.nested ? group : undefined;
    const row: LaneMatrixRow = {
      key: r.scope.node,
      header: rowHeader(r),
      cells: COLUMNS.map((column) => cell(r.scope, column)),
      nested: r.nested,
      nestedLast: r.nested && !control && !rows[i + 1]?.nested,
    };
    return control ? [row, expandControl(control)] : [row];
  });

  return (
    <div data-testid={AutonomyMatrixTestId.Root}>
      <LaneMatrix
        caption={t("tableCaption")}
        columns={COLUMNS.map((column) => ({
          key: column,
          header: (
            <LaneHead
              icon={<ZibbyOrb size={16} state={column === "semi" ? "think" : "speak"} />}
              meaning={t(`colMeaning_${column}`)}
              title={t(`col_${column}`)}
              tone={column}
            />
          ),
        }))}
        rowHeader={t("tableName")}
        rows={matrixRows}
      />
    </div>
  );
}
