"use client";

import { Checkbox, Container, Row, Stack, Tag, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { DiffFile } from "../../bridge/state/diffFiles";
import { useSessionFlags } from "../useSessionFlags";

export enum PrChangesTestId {
  Root = "inbox-pr-changes",
  /** Suffixed with the file path. */
  Row = "inbox-pr-changes-row",
  Status = "inbox-pr-changes-status",
  Viewed = "inbox-pr-changes-viewed",
  More = "inbox-pr-changes-more",
  Partial = "inbox-pr-changes-partial",
}

/** How many files the list shows before it points at the full diff below. */
export const PR_CHANGES_LIMIT = 5;

/** Session storage key of the Viewed marks; ids are `<projectId>#<number>:<path>`. */
export const VIEWED_KEY = "zibby.inbox.prChanges.viewed";

export interface PrChangesProps {
  files: readonly DiffFile[];
  /** Keys the Viewed marks, per PR for the browser session. */
  pr: { projectId: string; number: number };
  /** The diff endpoint cut the diff short, so the list may miss files. */
  truncated?: boolean;
}

/**
 * The PR detail "Changes" list: the first files with an A/M/D mark, `+/−` counts and a
 * client-only "Viewed" checkbox (session storage, per PR), then a notice when the list is cut. The full diff stays below.
 */
export function PrChanges({ files, pr, truncated = false }: PrChangesProps) {
  const t = useTranslations("inboxPage.prs");
  const [viewed, setViewed] = useSessionFlags(VIEWED_KEY);
  const idOf = (path: string) => `${pr.projectId}#${pr.number}:${path}`;
  const shown = files.slice(0, PR_CHANGES_LIMIT);
  return (
    <Stack data-testid={PrChangesTestId.Root} gap="100">
      <Typography type="labelSm">{t("changes.title")}</Typography>
      <Stack gap="75">
        {shown.map((f) => (
          <Row
            align="center"
            data-testid={`${PrChangesTestId.Row}-${f.path}`}
            gap="100"
            key={f.path}
          >
            <Tag
              mono
              data-testid={PrChangesTestId.Status}
              size="sm"
              title={t(`changes.status.${f.status}`)}
            >
              {f.status}
            </Tag>
            <Container grow minW0>
              <Typography mono truncate type="label" variant="primary">
                {f.path}
              </Typography>
            </Container>
            <Typography mono type="label">
              +{f.added} −{f.removed}
            </Typography>
            <Row align="center" gap="50">
              <Checkbox
                checked={viewed[idOf(f.path)] ?? false}
                data-testid={`${PrChangesTestId.Viewed}-${f.path}`}
                label={t("changes.viewedAria", { path: f.path })}
                onChange={(on) => setViewed(idOf(f.path), on)}
                size="sm"
              />
              <Typography aria-hidden type="label">
                {t("diff.viewed")}
              </Typography>
            </Row>
          </Row>
        ))}
      </Stack>
      {files.length > PR_CHANGES_LIMIT && (
        <Typography data-testid={PrChangesTestId.More} type="note" variant="secondary">
          {t("changes.more", { shown: PR_CHANGES_LIMIT, total: files.length })}
        </Typography>
      )}
      {truncated && (
        <Typography data-testid={PrChangesTestId.Partial} type="note" variant="secondary">
          {t("changes.partial")}
        </Typography>
      )}
    </Stack>
  );
}
