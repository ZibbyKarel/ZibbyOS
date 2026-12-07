"use client";

import type { ChatWidget } from "@zibby/contracts";
import { CanvasCard, useResolvedTheme } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { canvasUrls } from "../../canvas/canvasUrl";
import { useOptionalChat } from "../../chat/ChatContext";
import { openWidget } from "./openWidget";

export interface CanvasWidgetCardProps {
  widget: Extract<ChatWidget, { kind: "canvas" }>;
}

/**
 * `canvas` — a page the agent published. Desktop: opens the side panel; phone: no split, the card
 * is a link that opens the page in the system browser (when the canvas origin is reachable).
 */
export function CanvasWidgetCard({ widget }: CanvasWidgetCardProps) {
  const t = useTranslations("zibby.canvas");
  const theme = useResolvedTheme();
  const phone = useIsPhone();
  const chat = useOptionalChat();
  const { id, version, title } = widget;
  const urls = canvasUrls(id, version, theme);
  const thumb = urls.frame ?? urls.external;
  const open = chat ? () => openWidget(chat, widget) : undefined;
  return (
    <CanvasCard
      colorScheme={theme}
      href={phone ? (urls.external ?? undefined) : undefined}
      note={thumb ? undefined : t("card.openOnMac")}
      onOpen={phone ? undefined : open}
      // No canvas origin → nothing to preview; a blank page keeps the card shape.
      src={thumb ?? "about:blank"}
      title={title}
      version={version}
    />
  );
}
