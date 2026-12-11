"use client";

import type { InboxPr } from "@zibby/contracts";
import {
  Button,
  Container,
  Divider,
  IconTile,
  MetricStrip,
  type MetricStripItem,
  Row,
  Stack,
  StatePill,
  Tag,
  type TagTone,
  TextLink,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { diffFiles } from "../../bridge/state/diffFiles";
import { ChatAboutButton } from "../../chat/components/ChatAboutButton";
import { prChatAbout } from "../prChatAbout";
import { parentPr, prAncestors, prBaseLabel, prChildren, prState, prWaits } from "../inbox";
import { PrChanges } from "./PrChanges";
import { PrConversation } from "./PrConversation";
import { PrReviewButton } from "./PrReviewButton";
import { PrReviewers } from "./PrReviewers";
import { useInboxPrDiffQuery } from "../queries";
import { useElapsedLabel } from "../useElapsedLabel";
import { PrStackPath } from "./PrStackPath";
import { PrThreads, type ThreadDraft } from "./PrThreads";
import { ExternalAnchor, NavLink } from "./links";

export enum PrDetailTestId {
  Root = "inbox-pr-detail",
  Header = "inbox-pr-detail-header",
  Body = "inbox-pr-detail-body",
  Title = "inbox-pr-detail-title",
  Loading = "inbox-pr-detail-loading",
  Error = "inbox-pr-detail-error",
  Retry = "inbox-pr-detail-retry",
  Truncated = "inbox-pr-detail-truncated",
  TooLarge = "inbox-pr-detail-too-large",
  /** The header block (no card, no stripe since the design audit; the id stays for callers). */
  Stripe = "inbox-pr-detail-stripe",
  Branches = "inbox-pr-detail-branches",
  Info = "inbox-pr-detail-info",
  StateChip = "inbox-pr-detail-state",
  CiChip = "inbox-pr-detail-ci",
  ReviewChip = "inbox-pr-detail-review",
  Item = "inbox-pr-detail-item",
  Stack = "inbox-pr-detail-stack",
  WaitText = "inbox-pr-detail-wait",
  DiffLabel = "inbox-pr-detail-diff-label",
}

const CI_SYMBOL = { passing: "✓", failing: "✗", pending: "…", unknown: "?" } as const;
/** CI chip colour = its state (rose failing, sky running, emerald passing). */
const CI_TONE: Record<InboxPr["ci"], TagTone> = {
  passing: "done",
  failing: "error",
  pending: "thinking",
  unknown: "neutral",
};

function DiffLoading() {
  const t = useTranslations("inboxPage.prs");
  return (
    <Typography data-testid={PrDetailTestId.Loading} type="bodySm" variant="secondary">
      {t("diff.loading")}
    </Typography>
  );
}

// The diff renderer is heavy and client-only — load it on first selection.
const PrDiff = dynamic(() => import("./PrDiff/PrDiff").then((m) => m.PrDiff), {
  ssr: false,
  loading: () => <DiffLoading />,
});

export interface PrDetailProps {
  pr: InboxPr;
  /** The unfiltered PR list — the stack path and wait text span filtered-out PRs. */
  all: readonly InboxPr[];
  /** Project name for the meta line; falls back to the repo. */
  projectName?: string | undefined;
  now: number;
  /** The inbox item whose linked PR this is — "ITEM KEY →". */
  item?: { key: string; href: string } | undefined;
  /** Selects another PR (stack path steps). */
  onSelect: (url: string) => void;
}

/**
 * The selected PR, the full-page sibling of the Bridge PR sheet: a header (kind glyph +
 * "Pull request" + mono `#n`, the title linking to GitHub, state / CI / review pills,
 * `head → base` with the diffstat, an info strip with project, author, age and the linked
 * item; for a stacked PR its stack path and what it merges after), then hairline-separated
 * sections — reviewers, review threads, conversation, the "Changes" file list — above
 * `Diff vs base` and the diff,
 * which scrolls on its own at lg+.
 */
export function PrDetail({ pr, all, projectName, now, item, onSelect }: PrDetailProps) {
  const t = useTranslations("inboxPage.prs");
  const tPage = useTranslations("inboxPage");
  const state = prState(pr);
  const stateLabel = (p: InboxPr) => t(`state.${prState(p).key}`, { team: p.reviewTeam ?? "" });
  const waits = prWaits(pr, all);
  const inStack = prAncestors(pr, all).length > 0 || prChildren(pr, all).length > 0;
  const base = prBaseLabel(pr, all);
  const waitText = waits.length
    ? t("waitText.waits", {
        prs: waits
          .map((w) => `#${w.number} (${stateLabel(w).toLowerCase()})`)
          .join(t("waitText.and")),
      })
    : parentPr(pr, all)
      ? t("waitText.below")
      : t("waitText.bottom", { base: base });
  const elapsedLabel = useElapsedLabel();
  const [drafts, setDrafts] = useState<Record<string, ThreadDraft>>({});
  const { data, isPending, isError, refetch } = useInboxPrDiffQuery(pr.projectId, pr.number);
  const tSheet = useTranslations("bridge.sheet");
  const files = useMemo(() => diffFiles(data?.diff ?? ""), [data]);

  const about = useMemo(
    () => prChatAbout(pr, { baseLabel: base, ...(data && { diff: data }) }),
    [pr, base, data],
  );

  let body;
  if (isPending) body = <DiffLoading />;
  else if (isError)
    body = (
      <Row gap="150">
        <Typography data-testid={PrDetailTestId.Error} type="bodySm" variant="secondary">
          {t("diff.error")}
        </Typography>
        <Button
          data-testid={PrDetailTestId.Retry}
          intent="ghost"
          onClick={() => void refetch()}
          size="sm"
        >
          {t("diff.retry")}
        </Button>
      </Row>
    );
  else if (data.truncated && data.diff === "")
    body = (
      <Typography data-testid={PrDetailTestId.TooLarge} type="bodySm" variant="secondary">
        {t("diff.tooLarge")}
      </Typography>
    );
  else
    body = (
      <Stack gap="100">
        {data.truncated && (
          <Typography data-testid={PrDetailTestId.Truncated} type="note" variant="secondary">
            {t("diff.truncated")}
          </Typography>
        )}
        <PrDiff diff={data.diff} />
      </Stack>
    );

  const info: MetricStripItem[] = [
    { id: "project", label: tSheet("pr.project"), value: projectName ?? pr.repo },
    { id: "author", label: tSheet("pr.author"), value: pr.authorName ?? pr.author },
    ...(item
      ? [
          {
            id: "issue",
            label: tSheet("pr.issue"),
            value: (
              <TextLink data-testid={PrDetailTestId.Item} href={item.href} linkComponent={NavLink}>
                {t("item", { key: item.key })}
              </TextLink>
            ),
          },
        ]
      : []),
  ];

  return (
    <Stack grow minH0 data-testid={PrDetailTestId.Root} gap="200">
      <Container data-testid={PrDetailTestId.Header} shrink={false}>
        <Stack data-testid={PrDetailTestId.Stripe} gap="150">
          <Row align="center" gap="100">
            <IconTile glyph="branch" radius="sm" size="xs" tone="neutral" />
            <Typography type="label">{tSheet("kind.pr")}</Typography>
            <Container grow minW0>
              <Typography mono type="label" variant="primary">
                #{pr.number} · {elapsedLabel(pr.createdAt, now)}
              </Typography>
            </Container>
            <ChatAboutButton about={about} />
            <PrReviewButton drafts={drafts} onDraftsChange={setDrafts} pr={pr} />
          </Row>
          {/* Design: 19px — `xl` (21px) is the nearest DS step. */}
          <TextLink data-testid={PrDetailTestId.Title} href={pr.url} linkComponent={ExternalAnchor}>
            <Typography wrapAnywhere size="xl" type="h3">
              {pr.title}
            </Typography>
          </TextLink>
          <Row wrap gap="75">
            <StatePill
              data-testid={PrDetailTestId.StateChip}
              label={stateLabel(pr)}
              state={state.tone === "neutral" ? "idle" : state.tone}
            />
            <Tag data-testid={PrDetailTestId.CiChip} tone={CI_TONE[pr.ci]}>
              {t("ci", { symbol: CI_SYMBOL[pr.ci], state: tPage(`ci.${pr.ci}`) })}
            </Tag>
            <Tag data-testid={PrDetailTestId.ReviewChip} tone="neutral">
              {t("reviewChip", { review: tPage(`review.${pr.review}`) })}
            </Tag>
          </Row>
          <Row wrap data-testid={PrDetailTestId.Branches} gap="75">
            <Tag mono>{pr.headRef ?? "—"}</Tag>
            <Typography aria-hidden type="label">
              →
            </Typography>
            <Tag mono>{base}</Tag>
            {data && !data.truncated ? (
              <Typography mono type="label">
                +{files.reduce((n, f) => n + f.added, 0)} −
                {files.reduce((n, f) => n + f.removed, 0)} ·{" "}
                {tSheet("pr.files", { count: files.length })}
              </Typography>
            ) : null}
          </Row>
          <MetricStrip data-testid={PrDetailTestId.Info} items={info} />
          {inStack && (
            <Stack data-testid={PrDetailTestId.Stack} gap="100">
              <PrStackPath all={all} onSelect={onSelect} pr={pr} />
              <Typography data-testid={PrDetailTestId.WaitText} type="bodySm" variant="secondary">
                {waitText}
              </Typography>
            </Stack>
          )}
        </Stack>
      </Container>
      <Divider />
      {/* At lg the column has a fixed height, so this is the only thing that scrolls (reviewers,
          threads, conversation and the diff); below lg it is content-sized and the page scrolls. */}
      <Container
        grow
        aria-label={t("diff.region")}
        data-testid={PrDetailTestId.Body}
        minHeight="0"
        overflowY="auto"
        role="region"
        tabIndex={0}
      >
        <Stack gap="200">
          <PrReviewers number={pr.number} projectId={pr.projectId} />
          <PrThreads
            drafts={drafts}
            now={now}
            number={pr.number}
            onDraftsChange={setDrafts}
            projectId={pr.projectId}
          />
          <PrConversation now={now} number={pr.number} projectId={pr.projectId} />
          {files.length > 0 && (
            <PrChanges
              files={files}
              pr={{ projectId: pr.projectId, number: pr.number }}
              truncated={data?.truncated ?? false}
            />
          )}
          <Divider />
          <Typography data-testid={PrDetailTestId.DiffLabel} type="labelSm">
            {t("diffVs", { base })}
          </Typography>
          {body}
        </Stack>
      </Container>
    </Stack>
  );
}
