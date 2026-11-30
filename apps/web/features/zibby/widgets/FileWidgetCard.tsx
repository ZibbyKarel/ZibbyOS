"use client";

import type { ChatWidget } from "@zibby/contracts";
import {
  Button,
  Card,
  Container,
  Icon,
  Stack,
  TextLink,
  Typography,
  iconForFile,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { useOptionalChat } from "../../chat/ChatContext";
import { chatFileUrl, fileName } from "../../files/fileUrl";

export enum FileWidgetCardTestId {
  Root = "file-widget-card",
  Open = "file-widget-card-open",
  Link = "file-widget-card-link",
}

export interface FileWidgetCardProps {
  widget: Extract<ChatWidget, { kind: "file" }>;
}

/** `file` — a local file the agent wants to show. In a chat the button opens it in the side panel; elsewhere it links to the raw file. */
export function FileWidgetCard({ widget }: FileWidgetCardProps) {
  const t = useTranslations("zibby.file.card");
  const phone = useIsPhone();
  const chat = useOptionalChat();
  const inPanel = !phone && chat !== null;
  const name = fileName(widget.path);
  return (
    <Card background="raised" data-testid={FileWidgetCardTestId.Root} radius="lg">
      <Container padding={["100", "150"]}>
        <Stack align="center" direction="row" gap="100">
          <Icon name={iconForFile(name)} size="sm" />
          <Container grow minW0>
            <Typography truncate size="sm" type="note" weight="semibold">
              {widget.title ?? name}
            </Typography>
            <Typography truncate size="xs" type="note" variant="tertiary">
              {widget.path}
            </Typography>
          </Container>
          {inPanel ? (
            <Button
              data-testid={FileWidgetCardTestId.Open}
              intent="secondary"
              onClick={() =>
                chat.openFile({ fileId: widget.fileId, path: widget.path, title: widget.title })
              }
              size="sm"
            >
              {t("open")}
            </Button>
          ) : (
            <TextLink
              data-testid={FileWidgetCardTestId.Link}
              href={chatFileUrl(widget.fileId)}
              rel="noopener noreferrer"
              target="_blank"
            >
              <Typography size="sm" type="note">
                {t("openInBrowser")}
              </Typography>
            </TextLink>
          )}
        </Stack>
      </Container>
    </Card>
  );
}
