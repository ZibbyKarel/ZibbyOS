"use client";

import type { BlackboardRecordView } from "@zibby/contracts";
import { Button, Card, Container, Pressable, Stack, Typography } from "@zibby/design-system";
import { useFormatter, useTranslations } from "next-intl";
import { usePromoteBlackboardMutation } from "../mutations/usePromoteBlackboardMutation";
import { ActionError } from "./ActionError";
import { StatusChips, TYPE_LOOK, TypeChip } from "./RecordChips";
import { useAuthorLabel } from "./useAuthorLabel";

export enum BlackboardCardTestId {
  Root = "blackboard-card",
  Open = "blackboard-card-open",
  Reply = "blackboard-card-reply",
  Promote = "blackboard-card-promote",
}

export interface BlackboardCardProps {
  record: BlackboardRecordView;
  projectName?: string;
  now: number;
  onOpen: () => void;
}

/** One record on the agent board. The title area opens its thread. */
export function BlackboardCard({ record, projectName, now, onOpen }: BlackboardCardProps) {
  const t = useTranslations("blackboard.card");
  const format = useFormatter();
  const authorLabel = useAuthorLabel();
  const promote = usePromoteBlackboardMutation();
  const { type, status } = record;
  const canReply = (type === "question" || type === "need") && status === "open";
  const canPromote = type === "finding" && status !== "promoted" && !record.pinned;

  return (
    <Card data-testid={BlackboardCardTestId.Root} tone={TYPE_LOOK[type].tone}>
      <Container padding="150">
        <Stack gap="100">
          <Pressable
            aria-label={t("open", { title: record.title })}
            data-testid={BlackboardCardTestId.Open}
            onClick={onOpen}
          >
            <Stack align="stretch" gap="75">
              <Stack wrap direction="row" gap="75">
                <TypeChip type={type} />
                <StatusChips record={record} />
              </Stack>
              <Typography lines={3} size="sm" type="text" weight="semibold">
                {record.title}
              </Typography>
              {record.body && (
                <Typography lines={2} size="xs" type="note" variant="secondary">
                  {record.body}
                </Typography>
              )}
              <Typography mono wrapAnywhere size="2xs" type="note" variant="tertiary">
                {[
                  authorLabel(record.author),
                  projectName,
                  format.relativeTime(new Date(record.createdAt), now),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Typography>
              {record.replies > 0 && (
                <Typography size="xs" type="note" variant="secondary">
                  {t("replies", { count: record.replies })}
                </Typography>
              )}
              {type === "finding" && (
                <Typography size="xs" type="note" variant="secondary">
                  {t("readers", { count: record.readers })}
                </Typography>
              )}
              {type === "insight" && (
                <Typography size="xs" type="note" variant="secondary">
                  {t("sources", { count: record.sources?.length ?? 0 })}
                </Typography>
              )}
            </Stack>
          </Pressable>
          {canReply && (
            <Stack direction="row">
              <Button
                data-testid={BlackboardCardTestId.Reply}
                intent="ghost"
                onClick={onOpen}
                size="sm"
              >
                {t("reply")}
              </Button>
            </Stack>
          )}
          {canPromote && (
            <Stack align="start" gap="50">
              <Button
                data-testid={BlackboardCardTestId.Promote}
                disabled={promote.isPending}
                intent="ghost"
                onClick={() => promote.mutate({ params: { id: record.id } })}
                size="sm"
              >
                {t("promote")}
              </Button>
              <Typography size="2xs" type="note" variant="tertiary">
                {t("promoteHint")}
              </Typography>
            </Stack>
          )}
          <ActionError error={promote.error} />
        </Stack>
      </Container>
    </Card>
  );
}
