"use client";

import type { ChatWidget } from "@zibby/contracts";
import { Button, Card, Container, Icon, Stack, TextLink, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { useOptionalChat } from "../../chat/ChatContext";
import { openWidget } from "./openWidget";

export enum PageWidgetCardTestId {
  Root = "page-widget-card",
  Open = "page-widget-card-open",
  Link = "page-widget-card-link",
}

export interface PageWidgetCardProps {
  widget: Extract<ChatWidget, { kind: "page" }>;
}

/** `page` — an internal ZibbyOS page. In a chat the button opens it in the side panel; elsewhere it navigates there. */
export function PageWidgetCard({ widget }: PageWidgetCardProps) {
  const t = useTranslations("zibby.page.card");
  const phone = useIsPhone();
  const chat = useOptionalChat();
  const inPanel = !phone && chat !== null;
  return (
    <Card background="raised" data-testid={PageWidgetCardTestId.Root} radius="lg">
      <Container padding={["100", "150"]}>
        <Stack align="center" direction="row" gap="100">
          <Icon name="layout" size="sm" />
          <Container grow minW0>
            <Typography truncate size="sm" type="note" weight="semibold">
              {widget.title ?? widget.path}
            </Typography>
            <Typography truncate size="xs" type="note" variant="tertiary">
              {widget.path}
            </Typography>
          </Container>
          {inPanel ? (
            <Button
              data-testid={PageWidgetCardTestId.Open}
              intent="secondary"
              onClick={() => openWidget(chat, widget)}
              size="sm"
            >
              {t("open")}
            </Button>
          ) : (
            <TextLink data-testid={PageWidgetCardTestId.Link} href={widget.path}>
              <Typography size="sm" type="note">
                {t("openInApp")}
              </Typography>
            </TextLink>
          )}
        </Stack>
      </Container>
    </Card>
  );
}
