"use client";

import {
  Alert,
  Container,
  EmptyState,
  Grid,
  MetricStrip,
  Panel,
  PatternCard,
  type PatternCardRef,
  Row,
  Stack,
  ToggleChip,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { useProjectsQuery } from "../../projects";
import { usePromoteReviewRuleMutation } from "../mutations";
import { type ScopedReviewRule, useReviewRulesAllScopesQuery } from "../queries";

const GLOBAL_SCOPE = "_global";

type PatternFilter = "all" | "waiting" | "accepted";

const isAccepted = (r: ScopedReviewRule) => r.scope === "global";
const isWaiting = (r: ScopedReviewRule) => r.scope === "project" && r.status === "active";

/** Up to three distinct `#n` references from the rule's evidence PR urls, each linking to its PR. */
export function prRefs(rule: Pick<ScopedReviewRule, "occurrences">): PatternCardRef[] {
  const seen = new Map<string, PatternCardRef>();
  for (const o of rule.occurrences) {
    const n = /\/(?:pull|merge_requests)\/(\d+)/.exec(o.prUrl)?.[1];
    if (n && !seen.has(o.prUrl)) seen.set(o.prUrl, { label: `#${n}`, href: o.prUrl });
  }
  return [...seen.values()].slice(0, 3);
}

/** One promote-mutation instance per row — `promote` needs the rule's OWN
 *  scope key (its project id, never `_global`), so this can't be hoisted to a
 *  single hook call in the parent without breaking the rules of hooks. */
function PatternRow({
  rule,
  t,
}: {
  rule: ScopedReviewRule;
  // Loosely typed (not `ReturnType<typeof useTranslations>`) — passing that
  // generic overload through a prop blows up `tsc`'s type-instantiation depth
  // on the `t()` calls below.
  t: (key: string, values?: Record<string, string | number>) => string;
}) {
  const promote = usePromoteReviewRuleMutation(rule.scopeKey);
  const canPromote = isWaiting(rule);
  return (
    <PatternCard
      acceptLabel={t("promote")}
      accepted={isAccepted(rule)}
      acceptedLabel={t("overviewAccepted")}
      count={rule.occurrences.length}
      countLabel={t("evidence", { count: rule.occurrences.length })}
      onAccept={
        canPromote
          ? () =>
              promote.mutate({ params: { projectId: rule.scopeKey, ruleId: rule.id }, body: {} })
          : undefined
      }
      refs={prRefs(rule)}
      rule={rule.rule}
      scope={`${rule.scope} · ${rule.status}`}
    />
  );
}

/**
 * `/governance/patterns` — learned review rules (`libs/contracts/src/review-learning`,
 * O-10: "the same thing as review-learning rules") as `PatternCard` rows in one card, with
 * client-side filter chips (all / waiting for promotion / accepted): every
 * project's scope plus `_global`, flattened. "Accept as rule" calls the one
 * mutation the contract has — `promote` — which widens an already-`active`
 * project rule to global. There is no dismiss/retire endpoint (a rule is born
 * from the nightly pass and only ever activated by the `review-rule` approval,
 * never deleted by a client), so `PatternCard`'s dismiss action is omitted
 * rather than invented against a non-existent route.
 */
export function PatternsScreen() {
  const t = useTranslations("policy.patterns");
  const { data: projects = [] } = useProjectsQuery();
  const scopes = [GLOBAL_SCOPE, ...projects.map((p) => p.id)];
  const rulesQuery = useReviewRulesAllScopesQuery(scopes);

  const [filter, setFilter] = useState<PatternFilter>("all");

  const rules = rulesQuery.data ?? [];
  const accepted = rules.filter(isAccepted).length;
  const waiting = rules.filter(isWaiting).length;
  const shown =
    filter === "waiting"
      ? rules.filter(isWaiting)
      : filter === "accepted"
        ? rules.filter(isAccepted)
        : rules;
  const chips: { key: PatternFilter; label: string; count: number }[] = [
    { key: "all", label: t("filterAll"), count: rules.length },
    { key: "waiting", label: t("overviewWaiting"), count: waiting },
    { key: "accepted", label: t("overviewAccepted"), count: accepted },
  ];
  const evidence = rules.reduce((sum, r) => sum + r.occurrences.length, 0);

  return (
    <Container padding={["300", "350"]}>
      <Stack gap="250">
        <Stack gap="50">
          <Typography type="pageTitle">{t("title")}</Typography>
          <Container maxWidth="720px">
            <Typography type="body" variant="secondary">
              {t("lede")}
            </Typography>
          </Container>
        </Stack>
        {rulesQuery.isPending ? (
          <QueryLoading />
        ) : rulesQuery.isError ? (
          <QueryError onRetry={rulesQuery.refetch} />
        ) : rules.length === 0 ? (
          <EmptyState body={t("empty")} icon="spark" title={t("emptyTitle")} />
        ) : (
          <Grid gap="250" sidebar="right">
            <Stack gap="150">
              <Row wrap aria-label={t("filterAria")} gap="75" role="group">
                {chips.map((c) => (
                  <ToggleChip
                    data-testid={`patterns-filter-${c.key}`}
                    key={c.key}
                    onClick={() => setFilter(c.key)}
                    pressed={filter === c.key}
                  >
                    {c.label}{" "}
                    <Typography mono as="span" type="labelSm" variant="tertiary">
                      {c.count}
                    </Typography>
                  </ToggleChip>
                ))}
              </Row>
              {shown.length === 0 ? (
                <Typography data-testid="patterns-filter-empty" type="bodySm" variant="secondary">
                  {t("filterEmpty")}
                </Typography>
              ) : (
                <Panel padding="0">
                  {shown.map((rule) => (
                    <PatternRow
                      key={`${rule.scopeKey}-${rule.id}`}
                      rule={rule}
                      t={t as (key: string, values?: Record<string, string | number>) => string}
                    />
                  ))}
                </Panel>
              )}
            </Stack>
            <Stack gap="150">
              <Panel header={t("overview")} padding={["150", "200"]}>
                <MetricStrip
                  items={[
                    { id: "waiting", label: t("overviewWaiting"), value: waiting },
                    { id: "accepted", label: t("overviewAccepted"), value: accepted },
                    { id: "evidence", label: t("overviewEvidence"), value: evidence },
                  ]}
                />
              </Panel>
              <Alert severity="info">{t("promoteInfo")}</Alert>
            </Stack>
          </Grid>
        )}
      </Stack>
    </Container>
  );
}
