"use client";

import type { Decision, GlobalGateRule } from "@zibby/contracts";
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
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { useGateRulesQuery } from "../queries";
import { DECISION_META, ruleGlyph, ruleLabel } from "../gate";
import { RuleTooltipContent } from "./RuleTooltipContent";

/** The matrix columns, in reading order (strictest first). */
const COLUMNS: Decision[] = ["deny", "ask", "notify", "allow"];

export enum GateRulesSectionTestId {
  Root = "gate-rules-section",
  /** Suffixed with the rule id. */
  Badge = "gate-rules-badge",
  /** „Pravidla se nastavují v Úrovních autonomie…“ */
  ReadOnly = "gate-rules-read-only",
  /** Top-right: to `/governance/autonomy`, where the rules are set. */
  AutonomyLink = "gate-rules-autonomy-link",
}

/**
 * `/governance/gates` — a read-only overview of the gate rules as a matrix: columns deny / ask /
 * notify / allow, one „Výchozí“ row (the untagged rules at the root, the system rules at their
 * computed default decisions) and one row per department with tagged rules. A badge is the
 * rule's name and a glyph for what it concerns. Per-node values are set and shown in the autonomy
 * tree (`/governance/autonomy`, linked top-right); custom and department rules come from the API.
 */
export function GateRulesSection() {
  const t = useTranslations("gates");
  const tk = useTranslations();
  const rulesQuery = useGateRulesQuery();
  const rules = rulesQuery.data ?? [];
  const router = useRouter();

  if (rulesQuery.isPending) return <QueryLoading />;
  if (rulesQuery.isError) return <QueryError onRetry={() => void rulesQuery.refetch()} />;

  const badge = (r: GlobalGateRule) => (
    <Tooltip content={<RuleTooltipContent decision={r.decision} rule={r} />} key={r.id} size="lg">
      <Tag data-testid={`${GateRulesSectionTestId.Badge}-${r.id}`} tabIndex={0} tone="neutral">
        <Stack inline align="center" as="span" direction="row" gap="50">
          <Icon name={ruleGlyph(r.match)} size="xs" />
          {ruleLabel(r)}
        </Stack>
      </Tag>
    </Tooltip>
  );

  const row = (
    key: string,
    label: string,
    list: GlobalGateRule[],
    nested = false,
  ): LaneMatrixRow => ({
    key,
    ...(nested ? { nested: true } : { tinted: true }),
    header: (
      <Row align="start" gap="100">
        <IconTile glyph={nested ? "users" : "shield"} size="sm" tone="neutral" />
        <Typography type="label" variant="primary">
          {label}
        </Typography>
      </Row>
    ),
    cells: COLUMNS.map((d) => (
      <LaneCell aria-label={t(`decision_.${d}`)} key={d} role="group">
        {list.filter((r) => r.decision === d).map(badge)}
      </LaneCell>
    )),
  });

  // The API lists the rules at the root (no place), so this is the defaults only; per-node
  // values live in the autonomy tree. A department's tagged rules apply only to its runs.
  const departments = [...new Set(rules.flatMap((r) => (r.department ? [r.department] : [])))];
  const rows: LaneMatrixRow[] = [
    row(
      "global",
      t("rowGlobal"),
      rules.filter((r) => !r.department),
    ),
    ...departments.map((dep) =>
      row(
        `department-${dep}`,
        t("rowDepartment", { department: dep }),
        rules.filter((r) => r.department === dep),
        true,
      ),
    ),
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
