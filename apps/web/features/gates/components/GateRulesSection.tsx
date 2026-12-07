"use client";

import type { Decision, GlobalGateRule, GlobalGateRuleInput } from "@zibby/contracts";
import {
  Button,
  Icon,
  IconTile,
  LaneCell,
  LaneHead,
  LaneMatrix,
  type LaneMatrixRow,
  Row,
  Stack,
  Tag,
  Tooltip,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { ConfirmDeleteDialog } from "../../../components/ConfirmDeleteDialog/ConfirmDeleteDialog";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { useProjectsQuery } from "../../projects";
import {
  useCreateGateRuleMutation,
  useDeleteGateRuleMutation,
  useUpdateGateRuleMutation,
} from "../mutations";
import { useGateRulesQuery } from "../queries";
import { DECISION_META, ruleGlyph, ruleLabel, verbGlyph } from "../gate";
import { RuleModal } from "./RuleModal";
import { RuleTooltipContent } from "./RuleTooltipContent";

/** The matrix columns, in reading order (strictest first). */
const COLUMNS: Decision[] = ["deny", "ask", "notify", "allow"];

export enum GateRulesSectionTestId {
  Root = "gate-rules-section",
  /** Suffixed with the rule id: the editable badge of a global rule. */
  Badge = "gate-rules-badge",
  /** Suffixed with `-<projectId>-<decision>-<index>`: a read-only badge on a project row. */
  ProjectBadge = "gate-rules-project-badge",
  /** Suffixed with `-global`. */
  Expand = "gate-rules-expand",
  Add = "gate-rules-add",
}

/**
 * `/governance/gates` — the gate rules as a matrix like the autonomy levels: columns deny / ask /
 * notify / allow, one "Global rules" row and (collapsible) project rows beneath it. A badge is just
 * the rule's name and a glyph for what it concerns; clicking a global badge opens the editor, where
 * the decision (= the column) can be changed — system rules can be edited and moved, never deleted.
 * Gate rules are not project-scoped, so a project row inherits the global rules and differs only
 * where the project's own `autonomy_policy.always_ask` adds verbs to the ask column; rows that
 * don't differ stay hidden until expanded.
 */
export function GateRulesSection() {
  const t = useTranslations("gates");
  const tk = useTranslations();
  const rulesQuery = useGateRulesQuery();
  const rules = rulesQuery.data ?? [];
  const { data: projects = [] } = useProjectsQuery();

  const create = useCreateGateRuleMutation();
  const update = useUpdateGateRuleMutation();
  const remove = useDeleteGateRuleMutation();

  const [editing, setEditing] = useState<GlobalGateRule | "new" | null>(null);
  const [open, setOpen] = useState(false);
  // Deleting a rule can silently un-harden every agent/skill linked to it — confirm first.
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // A fresh editor never shows the previous save's error.
  const edit = (rule: GlobalGateRule | "new" | null) => {
    create.reset();
    update.reset();
    setEditing(rule);
  };
  const failed = update.error ?? create.error;
  const saveError = failed
    ? typeof failed === "object" && "status" in failed && failed.status === 409
      ? t("systemRuleLocked")
      : t("saveFailed")
    : undefined;

  const save = (input: GlobalGateRuleInput) => {
    const done = { onSuccess: () => setEditing(null) };
    if (editing && editing !== "new") {
      // RuleModal's form has no department field — re-attach the rule's own tag or saving
      // would silently un-tag it.
      const body = {
        ...input,
        ...(editing.department ? { department: editing.department } : {}),
      };
      update.mutate({ params: { id: editing.id }, body }, done);
    } else {
      create.mutate({ body: input }, done);
    }
  };

  if (rulesQuery.isPending) return <QueryLoading />;
  if (rulesQuery.isError) return <QueryError onRetry={() => void rulesQuery.refetch()} />;

  const globalBadge = (rule: GlobalGateRule) => (
    <Tooltip
      content={<RuleTooltipContent decision={rule.decision} rule={rule} />}
      key={rule.id}
      size="lg"
    >
      <Button
        data-testid={`${GateRulesSectionTestId.Badge}-${rule.id}`}
        icon={ruleGlyph(rule.match)}
        intent="ghost"
        onClick={() => edit(rule)}
        size="sm"
      >
        {ruleLabel(rule)}
      </Button>
    </Tooltip>
  );

  const readOnlyBadge = (
    key: string,
    glyph: ReturnType<typeof verbGlyph>,
    label: string,
    tip: ReactNode,
  ) => (
    <Tooltip content={tip} key={key} size="lg">
      <Tag
        data-testid={`${GateRulesSectionTestId.ProjectBadge}-${key}`}
        tabIndex={0}
        tone="neutral"
      >
        <Stack inline align="center" as="span" direction="row" gap="50">
          <Icon name={glyph} size="xs" />
          {label}
        </Stack>
      </Tag>
    </Tooltip>
  );

  const projectRows = projects
    .map((p) => ({ project: p, extra: p.autonomy_policy?.always_ask ?? [] }))
    .filter(({ extra }) => open || extra.length > 0);

  /** The show-all control: the last nested line under the global row. */
  const expandControl: LaneMatrixRow = {
    key: "global-expand",
    kind: "control",
    header: (
      <Button
        aria-expanded={open}
        aria-label={`${open ? tk("autopilot.collapse") : tk("autopilot.expand")}: ${t("rowGlobal")}`}
        data-testid={`${GateRulesSectionTestId.Expand}-global`}
        icon="chevron"
        intent="ghost"
        onClick={() => setOpen((o) => !o)}
        size="sm"
      >
        {open
          ? tk("autopilot.collapse")
          : `${tk("autopilot.expand")} (${tk("autopilot.placesCount", { count: projects.length })})`}
      </Button>
    ),
  };

  const rows: LaneMatrixRow[] = [
    {
      key: "global",
      tinted: true,
      header: (
        <Row align="start" gap="100">
          <IconTile glyph="shield" size="sm" tone="neutral" />
          <Typography type="label" variant="primary">
            {t("rowGlobal")}
          </Typography>
        </Row>
      ),
      cells: COLUMNS.map((d) => (
        <LaneCell aria-label={t(`decision_.${d}`)} key={d} role="group">
          {rules.filter((r) => r.decision === d).map(globalBadge)}
        </LaneCell>
      )),
    },
    ...projectRows.map(
      ({ project, extra }): LaneMatrixRow => ({
        key: `project-${project.id}`,
        nested: true,
        header: (
          <Row align="start" gap="100">
            <IconTile glyph="portfolio" size="sm" tone="neutral" />
            <Stack gap="25">
              <Typography type="label" variant="primary">
                {project.name}
              </Typography>
              <Typography size="xs" type="note" variant="tertiary">
                {t(extra.length > 0 ? "rowProjectOwn" : "rowProjectInherits")}
              </Typography>
            </Stack>
          </Row>
        ),
        cells: COLUMNS.map((d) => (
          <LaneCell aria-label={t(`decision_.${d}`)} key={d} role="group">
            {rules
              .filter((r) => r.decision === d)
              .map((r) =>
                readOnlyBadge(
                  `${project.id}-${r.id}`,
                  ruleGlyph(r.match),
                  ruleLabel(r),
                  <RuleTooltipContent decision={r.decision} rule={r} />,
                ),
              )}
            {d === "ask" &&
              extra.map((verb) =>
                readOnlyBadge(
                  `${project.id}-ask-${verb}`,
                  verbGlyph(verb),
                  verb,
                  <RuleTooltipContent decision="ask" verb={verb} />,
                ),
              )}
          </LaneCell>
        )),
      }),
    ),
    ...(projects.length > 0 ? [expandControl] : []),
  ];

  return (
    <Stack data-testid={GateRulesSectionTestId.Root} gap="200">
      <LaneMatrix
        caption={t("tableCaption")}
        columns={COLUMNS.map((d) => ({
          key: d,
          header: (
            <LaneHead
              icon={<Icon name={DECISION_META[d].icon} size="sm" tone={DECISION_META[d].tone} />}
              meaning={t(`decisionHint.${d}`)}
              title={t(`decision_.${d}`)}
            />
          ),
        }))}
        rowHeader={t("tableName")}
        rows={rows}
      />

      <Button
        block
        data-testid={GateRulesSectionTestId.Add}
        icon="plus"
        intent="ghost"
        onClick={() => edit("new")}
      >
        {t("addRule")}
      </Button>

      {editing && (
        <RuleModal
          error={saveError}
          initial={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onDelete={
            editing !== "new" && !editing.system
              ? () => {
                  setDeletingId(editing.id);
                  setEditing(null);
                }
              : undefined
          }
          onSave={save}
          pending={create.isPending || update.isPending}
        />
      )}

      {deletingId && (
        <ConfirmDeleteDialog
          body={t("deleteBody")}
          cancelLabel={tk("common.cancel")}
          confirmLabel={t("delete")}
          onCancel={() => setDeletingId(null)}
          onConfirm={() => {
            remove.mutate({ params: { id: deletingId } });
            setDeletingId(null);
          }}
          pending={remove.isPending}
          title={t("deleteTitle")}
        />
      )}
    </Stack>
  );
}
