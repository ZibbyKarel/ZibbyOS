"use client";

import {
  BLACKBOARD_BODY_MAX,
  type BlackboardRecordView,
  type BlackboardThread,
} from "@zibby/contracts";
import {
  Button,
  Card,
  Container,
  EmptyState,
  Panel,
  Stack,
  type SubNavLinkComponent,
  TextAreaField,
  TextLink,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { PageBreadcrumb } from "../../../components/layout/PageBreadcrumb";
import { useNow } from "../../../hooks/useNow";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { useProjectsQuery } from "../../projects/queries/useProjectsQuery";
import { useRunsQuery } from "../../runs/queries/useRunsQuery";
import { authorRunId } from "../board";
import { ActionError } from "../components/ActionError";
import { PlainText } from "../components/PlainText";
import { StatusChips, TypeChip } from "../components/RecordChips";
import { useAuthorLabel } from "../components/useAuthorLabel";
import { usePromoteBlackboardMutation } from "../mutations/usePromoteBlackboardMutation";
import { useReplyBlackboardMutation } from "../mutations/useReplyBlackboardMutation";
import { useResolveBlackboardMutation } from "../mutations/useResolveBlackboardMutation";
import { useBlackboardThreadQuery } from "../queries/useBlackboardThreadQuery";

export enum BlackboardThreadTestId {
  Root = "blackboard-thread",
  Record = "blackboard-thread-record",
  RunLink = "blackboard-thread-run",
  Reply = "blackboard-thread-reply",
  Send = "blackboard-thread-send",
  Resolve = "blackboard-thread-resolve",
  Promote = "blackboard-thread-promote",
  Read = "blackboard-thread-read",
  NotFound = "blackboard-thread-not-found",
}

const BOARD_HREF = "/dashboard/board?tab=agents" as Route;

export interface BlackboardThreadScreenProps {
  id: string;
}

/** `/dashboard/board/thread/<id>`: one thread with the operator's actions on it. */
export function BlackboardThreadScreen({ id }: BlackboardThreadScreenProps) {
  const t = useTranslations("blackboard.thread");
  const router = useRouter();
  const { data, isPending, error, refetch } = useBlackboardThreadQuery(id);

  const body = () => {
    if (isPending) return <QueryLoading />;
    // The store forgets records after 30 days, so a 404 wins over cached data.
    if (apiErrorStatus(error) === 404) {
      return (
        <EmptyState
          action={<Button onClick={() => router.push(BOARD_HREF)}>{t("back")}</Button>}
          body={t("notFoundBody")}
          data-testid={BlackboardThreadTestId.NotFound}
          title={t("notFound")}
        />
      );
    }
    if (!data) return <QueryError onRetry={() => void refetch()} />;
    return <Thread thread={data} />;
  };

  return (
    <Container data-testid={BlackboardThreadTestId.Root} padding={["300", "350"]}>
      {body()}
    </Container>
  );
}

function Thread({ thread }: { thread: BlackboardThread }) {
  const t = useTranslations("blackboard.thread");
  const tCard = useTranslations("blackboard.card");
  const format = useFormatter();
  const now = useNow(30_000);
  const authorLabel = useAuthorLabel();
  const { runs } = useRunsQuery();
  const projects = useProjectsQuery().data ?? [];
  const reply = useReplyBlackboardMutation();
  const resolve = useResolveBlackboardMutation();
  const promote = usePromoteBlackboardMutation();
  const [draft, setDraft] = useState("");

  const { root, replies, reads } = thread;
  const ago = (at: string) => format.relativeTime(new Date(at), now);
  const live = root.status === "open" || root.status === "answered";
  const takesReply = live && (root.type === "question" || root.type === "need");
  const projectName =
    root.projectId && (projects.find((p) => p.id === root.projectId)?.name ?? root.projectId);

  const record = (entry: BlackboardRecordView) => {
    const { author } = entry;
    const runId = author.kind === "agent" ? authorRunId(author, runs) : undefined;
    const canPromote =
      (entry.type === "finding" || entry.type === "answer") &&
      entry.status !== "promoted" &&
      !entry.pinned;
    return (
      <Card data-testid={BlackboardThreadTestId.Record} key={entry.id}>
        <Container padding="200">
          <Stack gap="100">
            <Stack wrap align="center" direction="row" gap="75">
              <TypeChip type={entry.type} />
              <StatusChips record={entry} />
              <Typography mono wrapAnywhere size="xs" type="note" variant="tertiary">
                {[authorLabel(author), ago(entry.createdAt)].join(" · ")}
              </Typography>
            </Stack>
            {entry.id === root.id && (
              <Typography wrapAnywhere type="h2">
                {entry.title}
              </Typography>
            )}
            <PlainText text={entry.body} />
            {author.kind === "agent" &&
              (runId ? (
                <Typography size="sm" type="text">
                  <TextLink
                    data-testid={BlackboardThreadTestId.RunLink}
                    href={`/activity/runs/${encodeURIComponent(runId)}` as Route}
                    linkComponent={Link as SubNavLinkComponent}
                  >
                    {t("run")}
                  </TextLink>
                </Typography>
              ) : (
                <Typography mono wrapAnywhere size="xs" type="note" variant="tertiary">
                  {t("noRun", { id: author.runId })}
                </Typography>
              ))}
            {entry.sources && (
              <Typography size="xs" type="note" variant="secondary">
                {tCard("sources", { count: entry.sources.length })}
              </Typography>
            )}
            {canPromote && (
              <Stack wrap align="center" direction="row" gap="100">
                <Button
                  data-testid={BlackboardThreadTestId.Promote}
                  disabled={promote.isPending}
                  intent="ghost"
                  onClick={() => promote.mutate({ params: { id: entry.id } })}
                  size="sm"
                >
                  {tCard("promote")}
                </Button>
                <Typography size="xs" type="note" variant="tertiary">
                  {tCard("promoteHint")}
                </Typography>
              </Stack>
            )}
          </Stack>
        </Container>
      </Card>
    );
  };

  const send = () =>
    reply.mutate(
      { params: { id: root.id }, body: { body: draft.trim() } },
      { onSuccess: () => setDraft("") },
    );

  return (
    <Stack gap="250">
      <PageBreadcrumb
        items={[{ label: t("board"), href: BOARD_HREF }, { label: root.title }]}
        linkComponent={Link as SubNavLinkComponent}
      />
      <Stack wrap align="center" direction="row" gap="150" justify="between">
        <Typography type="h1">{t("title")}</Typography>
        <Stack wrap align="center" direction="row" gap="150">
          {projectName && (
            <Typography mono size="xs" type="note" variant="tertiary">
              {projectName}
            </Typography>
          )}
          {live && (
            <Button
              data-testid={BlackboardThreadTestId.Resolve}
              disabled={resolve.isPending}
              intent="secondary"
              onClick={() => resolve.mutate({ params: { id: root.id } })}
              size="sm"
            >
              {t("close")}
            </Button>
          )}
        </Stack>
      </Stack>
      <ActionError error={resolve.error ?? promote.error} />

      {record(root)}
      {replies.length > 0 && (
        <Stack gap="150">
          <Typography type="h3">{t("replies", { count: replies.length })}</Typography>
          {replies.map(record)}
        </Stack>
      )}

      {takesReply && (
        <Stack align="stretch" gap="100">
          <TextAreaField
            data-testid={BlackboardThreadTestId.Reply}
            label={t("replyLabel")}
            maxLength={BLACKBOARD_BODY_MAX}
            onChange={(e) => setDraft(e.target.value)}
            value={draft}
          />
          <Stack direction="row" justify="end">
            <Button
              data-testid={BlackboardThreadTestId.Send}
              disabled={!draft.trim() || reply.isPending}
              intent="primary"
              onClick={send}
              size="sm"
            >
              {t("send")}
            </Button>
          </Stack>
        </Stack>
      )}
      {/* Outside the form: a 409 closes the thread and hides the field. */}
      <ActionError error={reply.error} />

      <Panel header={<Typography type="label">{t("reads")}</Typography>} padding="150">
        {reads.length === 0 ? (
          <Typography size="sm" type="note" variant="secondary">
            {t("noReads")}
          </Typography>
        ) : (
          <Stack as="ul" gap="75">
            {reads.map((read) => (
              <Stack
                as="li"
                data-testid={BlackboardThreadTestId.Read}
                key={`${read.recordId}/${read.runId}/${read.phaseId ?? ""}`}
              >
                <Typography mono wrapAnywhere size="xs" type="note" variant="secondary">
                  {[
                    authorLabel({
                      kind: "agent",
                      runId: read.runId,
                      agentId: read.agentId ?? read.runId,
                      phaseId: read.phaseId,
                    }),
                    read.recordId === root.id ? t("readRoot") : t("readReply"),
                    t(`via.${read.via}`),
                    ago(read.at),
                  ].join(" · ")}
                </Typography>
              </Stack>
            ))}
          </Stack>
        )}
      </Panel>
    </Stack>
  );
}
