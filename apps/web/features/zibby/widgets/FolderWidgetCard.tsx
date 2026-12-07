"use client";

import type { ChatWidget } from "@zibby/contracts";
import { Button, Card, Container, Icon, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { useOptionalChat } from "../../chat/ChatContext";
import { openWidget } from "./openWidget";
import { fileName } from "../../files/fileUrl";

export enum FolderWidgetCardTestId {
  Root = "folder-widget-card",
  Open = "folder-widget-card-open",
}

export interface FolderWidgetCardProps {
  widget: Extract<ChatWidget, { kind: "folder" }>;
}

/** `folder` — a local folder the agent wants to show (`show_folder`). In a chat the button browses it in the side panel; elsewhere only the path. */
export function FolderWidgetCard({ widget }: FolderWidgetCardProps) {
  const t = useTranslations("zibby.folder.card");
  const phone = useIsPhone();
  const chat = useOptionalChat();
  return (
    <Card background="raised" data-testid={FolderWidgetCardTestId.Root} radius="lg">
      <Container padding={["100", "150"]}>
        <Stack align="center" direction="row" gap="100">
          <Icon name="folder" size="sm" tone="accent" />
          <Container grow minW0>
            <Typography truncate size="sm" type="note" weight="semibold">
              {widget.title ?? fileName(widget.path)}
            </Typography>
            <Typography truncate size="xs" type="note" variant="tertiary">
              {widget.path}
            </Typography>
          </Container>
          {!phone && chat && (
            <Button
              data-testid={FolderWidgetCardTestId.Open}
              intent="secondary"
              onClick={() => openWidget(chat, widget)}
              size="sm"
            >
              {t("open")}
            </Button>
          )}
        </Stack>
      </Container>
    </Card>
  );
}
