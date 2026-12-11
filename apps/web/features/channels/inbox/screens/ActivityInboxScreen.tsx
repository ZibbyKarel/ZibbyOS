"use client";

import type { ChannelItem, ChannelItemState } from "@zibby/contracts";
import {
  Alert,
  Button,
  Container,
  DenseRow,
  DenseRowList,
  DetailTable,
  type DotTone,
  EmptyState,
  Icon,
  Row,
  Sheet,
  Stack,
  StatusDot,
  StickyLabel,
  type SubNavLinkComponent,
  Tag,
  type TagTone,
  TextLink,
  Typography,
} from "@zibby/design-system";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, useState } from "react";
import { QueryError } from "../../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../../components/LoadingState/QueryLoading";
import { useNow } from "../../../../hooks/useNow";
import { clockTime } from "../../../../utils/time";
import { useApprovalsQuery } from "../../../approvals";
import { TierLevelLabel } from "../../../autopilot/components/TierLevelLabel";
import { dayLabel, mentionGlyph } from "../../../bridge/widgets/MentionsWidget";
import { useChannelItemsQuery } from "../../../integrations/queries";

export enum ActivityInboxScreenTestId {
  Count = "activity-inbox-count",
  Sheet = "activity-inbox-sheet",
  Reply = "activity-inbox-reply",
}

/** State colour of each item state (colour = state only): the row dot and the state tag. */
const STATE_TONE: Record<ChannelItemState, DotTone & TagTone> = {
  new: "idle",
  "needs-draft": "working",
  triaged: "blocked",
  handled: "done",
  ignored: "idle",
};

function StateTags({ item }: { item: ChannelItem }) {
  const t = useTranslations("inbox");
  return (
    <Row wrap gap="50">
      <Tag tone={STATE_TONE[item.state]}>{t(`state.${item.state}`)}</Tag>
      {item.taskId && <Tag tone="thinking">{t("dispatched")}</Tag>}
      {item.reply && <Tag tone="done">{t("replied")}</Tag>}
    </Row>
  );
}

/** The read-only detail of one message: sender, the message, triage and what Zibby did with it. */
function MessageSheet({
  item,
  onClose,
  onPrev,
  onNext,
}: {
  item: ChannelItem;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}) {
  const t = useTranslations("activityInbox.sheet");
  const tCat = useTranslations("inbox.category");
  const tCol = useTranslations("activityInbox.column");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  return (
    <Sheet
      open
      closeLabel={tCommon("close")}
      footer={
        <Row wrap gap="75">
          <Icon name="lock" size="sm" tone="faint" />
          <Typography as="span" type="label">
            {t("readOnly")}
          </Typography>
          <TextLink href="/governance/autonomy" linkComponent={Link as SubNavLinkComponent}>
            {t("autonomyLink")}
          </TextLink>
        </Row>
      }
      headerActions={
        <Row gap="25">
          <Button
            aria-label={t("prev")}
            disabled={!onPrev}
            icon="arrowLeft"
            intent="ghost"
            onClick={onPrev}
            size="sm"
          />
          <Button
            aria-label={t("next")}
            disabled={!onNext}
            icon="arrow"
            intent="ghost"
            onClick={onNext}
            size="sm"
          />
        </Row>
      }
      onClose={onClose}
      title={
        <Row gap="100">
          {mentionGlyph(item.kind)}
          <span>{t("title")}</span>
          <Typography mono as="span" type="label">
            {item.id}
          </Typography>
        </Row>
      }
      width="lg"
    >
      <Stack data-testid={ActivityInboxScreenTestId.Sheet} gap="250">
        <Stack gap="100">
          <Typography type="h3">{item.from ?? "—"}</Typography>
          <Row wrap gap="75">
            <StateTags item={item} />
            <Typography mono as="span" type="label">
              {`${item.integrationId} · ${clockTime(item.receivedAt, locale)}`}
            </Typography>
          </Row>
        </Stack>
        <Stack gap="75">
          <Typography as="span" type="label">
            {t("message")}
          </Typography>
          {/* Law 4: inbound content is data — plain text, never markup. */}
          <Container padding={["150", "200"]} tint="panel-2">
            <Typography type="bodySm">{item.text}</Typography>
          </Container>
        </Stack>
        {item.triage && (
          <Stack gap="75">
            <Typography as="span" type="label">
              {t("triage")}
            </Typography>
            <DetailTable
              rows={[
                { cells: [tCol("triage"), tCat(item.triage.category)] },
                { cells: [tCol("tier"), <TierLevelLabel key="tier" tier={item.triage.tier} />] },
                ...(item.triage.summary ? [{ cells: [t("summary"), item.triage.summary] }] : []),
              ]}
            />
          </Stack>
        )}
        {(item.taskId || item.reply) && (
          <Stack gap="100">
            <Typography as="span" type="label">
              {t("did")}
            </Typography>
            {item.taskId && (
              <TextLink
                href={`/work/tasks/${encodeURIComponent(item.taskId)}`}
                linkComponent={Link as SubNavLinkComponent}
              >
                {t("openTask", { id: item.taskId })}
              </TextLink>
            )}
            {item.reply && (
              <Alert
                data-testid={ActivityInboxScreenTestId.Reply}
                severity="ok"
                title={t("reply", { time: clockTime(item.reply.sentAt, locale) })}
              >
                {item.reply.text}
              </Alert>
            )}
          </Stack>
        )}
      </Stack>
    </Sheet>
  );
}

/**
 * `/activity/channels` (ZB-07) — inbound channel items (mine-and-mentions) as one framed list
 * grouped by day: state dot, sender, a truncated preview (Law 4: inbound content is data, the
 * row is only a preview), triage category + autonomy level, source and state tags. A row opens a
 * read-only detail sheet with the full sanitized text. Read-only — reuses `useChannelItemsQuery`,
 * the same feed `InboxPanel` (Overview/project detail) already reads.
 */
export function ActivityInboxScreen() {
  const t = useTranslations();
  const locale = useLocale();
  const now = useNow(60_000);
  const { data: items = [], isPending, isError, refetch } = useChannelItemsQuery();
  const sorted = [...items].reverse();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIndex = sorted.findIndex((i) => i.id === selectedId);
  const selected = sorted[selectedIndex];
  // A reply parked as an approval that is still in the pending queue waits for the operator.
  const { data: queue = [] } = useApprovalsQuery();
  const pending = new Set(queue.map((a) => a.id));
  const waiting = sorted.filter((i) => i.approvalId && pending.has(i.approvalId)).length;

  return (
    <Container padding={["250", "350"]}>
      <Stack gap="150">
        <Stack gap="50">
          <Typography type="h1">{t("activityInbox.title")}</Typography>
          <Row wrap data-testid={ActivityInboxScreenTestId.Count} gap="75">
            <Typography as="span" type="label" variant="secondary">
              {t("activityInbox.count", { n: sorted.length })}
            </Typography>
            {waiting > 0 && (
              <>
                <Typography as="span" type="label">
                  ·
                </Typography>
                <StatusDot tone="blocked" />
                <Typography as="span" type="label" variant="secondary">
                  {t("activityInbox.waiting", { n: waiting })}
                </Typography>
              </>
            )}
          </Row>
        </Stack>

        {isPending ? (
          <QueryLoading />
        ) : isError ? (
          <QueryError onRetry={() => void refetch()} />
        ) : sorted.length === 0 ? (
          <EmptyState body={t("activityInbox.emptyBody")} title={t("activityInbox.emptyTitle")} />
        ) : (
          <DenseRowList>
            {sorted.map((item, n) => {
              const day = dayLabel(item.receivedAt, now, locale);
              const prev = sorted[n - 1];
              const newDay = !prev || dayLabel(prev.receivedAt, now, locale) !== day;
              return (
                <Fragment key={item.id}>
                  {newDay && (
                    <li>
                      <StickyLabel>{day}</StickyLabel>
                    </li>
                  )}
                  <DenseRow
                    cells={[
                      item.triage ? (
                        <Row wrap gap="75" key="triage">
                          <Typography as="span" type="note" variant="secondary">
                            {t(`inbox.category.${item.triage.category}`)}
                          </Typography>
                          <Tag icon="shield">
                            <TierLevelLabel tier={item.triage.tier} />
                          </Tag>
                        </Row>
                      ) : (
                        "—"
                      ),
                      <Row gap="50" key="source">
                        {mentionGlyph(item.kind)}
                        <Typography mono truncate as="span" type="label">
                          {`${item.integrationId} · ${clockTime(item.receivedAt, locale)}`}
                        </Typography>
                      </Row>,
                    ]}
                    dot={
                      <StatusDot
                        aria-label={t(`inbox.state.${item.state}`)}
                        role="img"
                        tone={STATE_TONE[item.state]}
                      />
                    }
                    hint={item.text}
                    onOpen={() => setSelectedId(item.id)}
                    tint={item.id === selectedId ? "selected" : undefined}
                    title={item.from ?? "—"}
                    trailing={<StateTags item={item} />}
                  />
                </Fragment>
              );
            })}
          </DenseRowList>
        )}
      </Stack>
      {selected && (
        <MessageSheet
          item={selected}
          onClose={() => setSelectedId(null)}
          onNext={
            selectedIndex < sorted.length - 1
              ? () => setSelectedId(sorted[selectedIndex + 1]?.id ?? null)
              : undefined
          }
          onPrev={
            selectedIndex > 0
              ? () => setSelectedId(sorted[selectedIndex - 1]?.id ?? null)
              : undefined
          }
        />
      )}
    </Container>
  );
}
