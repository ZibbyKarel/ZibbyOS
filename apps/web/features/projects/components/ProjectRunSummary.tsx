"use client";

import { Panel, Stack, Stat, Typography, normalizeStateTone } from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { useRunsQuery } from "../../runs";
import { EntityRunList } from "../../runs/components/EntityRunList";
import { runStateTone, runTitle } from "../../runs/run";
import { groupFilterParam } from "../../runs/statusGroups";
import { useProjectTaskStats } from "../queries";

/** How many of the project's newest runs the overview lists. */
const RECENT_RUNS = 5;

export interface ProjectRunSummaryProps {
  projectId: string;
}

/**
 * Per-project run summary on the project overview tab: a leading total plus one
 * tile per {@link RUN_STATUS_GROUPS} bucket, each a deep-link into the runs feed
 * pre-filtered to this project (and, for a bucket, its member states). Counts come
 * from the same unified `useRunsQuery` feed the runs screen reads, filtered client-
 * side by `projectId` — the field the API now joins onto every task-spawned run.
 *
 * Phase 108: the runs feed has no global scope any more — every tile's `href`
 * carries the project explicitly via `?project=<id>` (the pre-Phase-24
 * mechanism, restored), so a click needs no scope-arming side effect.
 *
 * Typed routes can't infer a query-string-carrying template stored in a variable,
 * so each `href` is cast `as Route` (the codebase-wide convention for `<Link>`).
 *
 * Under the tiles, "Recent runs": the project's newest runs from the same feed, each opening
 * its run page.
 *
 * F8d: `/runs` is deleted — every tile now points at `/activity/runs` (F2). Pre-existing
 * F2 limitation, not fixed here: the Archive screen only reads `?run=`, so
 * `?project=`/`?filter=` land inert (the archive opens unscoped/unfiltered
 * rather than 404ing).
 */
export function ProjectRunSummary({ projectId }: ProjectRunSummaryProps) {
  const t = useTranslations("runs");
  const tp = useTranslations("projects");
  const tp2 = useTranslations("projects.overview");
  const router = useRouter();
  const { total, groups } = useProjectTaskStats(projectId);
  const { runs } = useRunsQuery();
  const recent = useMemo(
    () =>
      runs
        .filter((r) => r.projectId === projectId)
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
        .slice(0, RECENT_RUNS)
        .map((r) => ({
          id: r.runId,
          label: runTitle(r),
          stateLabel: t(`state.${r.status}`),
          tone: normalizeStateTone(runStateTone(r.status) ?? "idle"),
          startedAt: r.startedAt,
        })),
    [runs, projectId, t],
  );

  return (
    <Panel header={tp("runsPanelTitle")} padding="300">
      <Stack gap="250">
        <Stack wrap direction="row" gap="450">
          <Link
            data-testid="project-run-summary-total"
            href={`/activity/runs?project=${projectId}` as Route}
          >
            <Stat icon="pulse" label={t("group.total")} tone="neutral" value={total} />
          </Link>
          {groups.map(({ group: g, count }) => {
            const href =
              `/activity/runs?project=${projectId}&filter=${groupFilterParam(g)}` as Route;
            return (
              <Link data-testid={`project-run-summary-${g.key}`} href={href} key={g.key}>
                <Stat
                  icon={g.icon}
                  label={t(`group.${g.key}`)}
                  tone={count > 0 ? g.tone : "neutral"}
                  value={count}
                />
              </Link>
            );
          })}
        </Stack>
        {recent.length > 0 && (
          <Stack data-testid="project-recent-runs" gap="100">
            <Typography type="labelSm">{tp2("recentRuns")}</Typography>
            <EntityRunList
              onOpen={(runId) => router.push(`/activity/runs/${runId}` as Route)}
              rows={recent}
            />
          </Stack>
        )}
      </Stack>
    </Panel>
  );
}
