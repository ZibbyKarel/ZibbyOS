"use client";

import type { Decision } from "@zibby/contracts";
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
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { useProjectsQuery } from "../../projects";
import { useGateRulesQuery } from "../queries";
import { DECISION_META, ruleGlyph, ruleLabel, verbGlyph } from "../gate";
import { RuleTooltipContent } from "./RuleTooltipContent";

/** The matrix columns, in reading order (strictest first). */
const COLUMNS: Decision[] = ["deny", "ask", "notify", "allow"];

export enum GateRulesSectionTestId {
  Root = "gate-rules-section",
  /** Suffixed with the rule id: the badge of a global rule. */
  Badge = "gate-rules-badge",
  /** Suffixed with `-<projectId>-<decision>-<index>`: a read-only badge on a project row. */
  ProjectBadge = "gate-rules-project-badge",
  /** Suffixed with `-global`. */
  Expand = "gate-rules-expand",
  /** „Pravidla se nastavují v Úrovních autonomie…“ */
  ReadOnly = "gate-rules-read-only",
  /** Top-right: to `/governance/autonomy`, where the rules are set. */
  AutonomyLink = "gate-rules-autonomy-link",
}

/**
 * `/governance/gates` — the gate rules as a matrix like the autonomy levels: columns deny / ask /
 * notify / allow, one "Global rules" row and (collapsible) project rows beneath it. A badge is just
 * the rule's name and a glyph for what it concerns. Read-only: the system rules' decisions are
 * computed from the autonomy actions (`/governance/autonomy`, linked top-right), and custom or
 * department rules are listed as stored (the API still serves their CRUD).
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

  const router = useRouter();
  const [open, setOpen] = useState(false);

  if (rulesQuery.isPending) return <QueryLoading />;
  if (rulesQuery.isError) return <QueryError onRetry={() => void rulesQuery.refetch()} />;

  const readOnlyBadge = (
    key: string,
    glyph: ReturnType<typeof verbGlyph>,
    label: string,
    tip: ReactNode,
    testId = `${GateRulesSectionTestId.ProjectBadge}-${key}`,
  ) => (
    <Tooltip content={tip} key={key} size="lg">
      <Tag data-testid={testId} tabIndex={0} tone="neutral">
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
          {rules
            .filter((r) => r.decision === d)
            .map((r) =>
              readOnlyBadge(
                r.id,
                ruleGlyph(r.match),
                ruleLabel(r),
                <RuleTooltipContent decision={r.decision} rule={r} />,
                `${GateRulesSectionTestId.Badge}-${r.id}`,
              ),
            )}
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
      <Row wrap align="center" gap="200" justify="between">
        <Row align="center" gap="100">
          <Icon name="lock" size="sm" />
          <Typography
            data-testid={GateRulesSectionTestId.ReadOnly}
            size="sm"
            type="text"
            variant="secondary"
          >
            {tk("autopilot.gov.gatesReadOnly")}
          </Typography>
        </Row>
        <Button
          data-testid={GateRulesSectionTestId.AutonomyLink}
          intent="ghost"
          onClick={() => router.push("/governance/autonomy" as Route)}
          size="sm"
        >
          {tk("autopilot.gov.gatesLink")}
        </Button>
      </Row>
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
    </Stack>
  );
}
