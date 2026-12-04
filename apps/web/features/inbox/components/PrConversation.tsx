"use client";

import {
  Avatar,
  Card,
  CardContent,
  Container,
  Markdown,
  Row,
  Stack,
  Tag,
  TextLink,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useElapsedLabel } from "../useElapsedLabel";
import { useInboxPrConversationQuery } from "../queries";
import { THREAD_PADDING } from "./ReviewThread/ReviewThread";

export enum PrConversationTestId {
  Root = "pr-conversation-root",
  Comment = "pr-conversation-comment",
  Awaiting = "pr-conversation-awaiting",
  Link = "pr-conversation-link",
}

export interface PrConversationProps {
  projectId: string;
  number: number;
  /** Epoch ms used for the relative comment ages. */
  now: number;
}

/** The PR's top-level conversation comments; the ones waiting on the operator are tagged. Reply on GitHub. */
export function PrConversation({ projectId, number, now }: PrConversationProps) {
  const t = useTranslations("inboxPage.conversation");
  const elapsed = useElapsedLabel();
  const { data } = useInboxPrConversationQuery(projectId, number);
  if (!data?.length) return null;
  return (
    <Container data-testid={PrConversationTestId.Root} shrink={false}>
      <Stack gap="150">
        <Typography type="labelSm">{t("title", { count: data.length })}</Typography>
        {data.map((c) => (
          <Card data-testid={PrConversationTestId.Comment} key={c.id}>
            <CardContent padding={THREAD_PADDING}>
              <Stack gap="50">
                <Row wrap gap="100">
                  <Avatar name={c.author?.login ?? t("unknownAuthor")} src={c.author?.avatarUrl} />
                  <Typography type="labelSm">{c.author?.login ?? t("unknownAuthor")}</Typography>
                  <Typography type="note" variant="tertiary">
                    {elapsed(c.createdAt, now)}
                  </Typography>
                  {c.awaiting ? (
                    <Tag data-testid={PrConversationTestId.Awaiting} tone="blocked">
                      {t("awaiting")}
                    </Tag>
                  ) : null}
                  {c.url ? (
                    <TextLink
                      data-testid={PrConversationTestId.Link}
                      href={c.url}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      {t("openOnGithub")}
                    </TextLink>
                  ) : null}
                </Row>
                <Markdown escapeHtml source={c.body} />
              </Stack>
            </CardContent>
          </Card>
        ))}
      </Stack>
    </Container>
  );
}
