"use client";

import { Button, Container, Stack, ZibbyPanelHeader } from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useRef } from "react";
import type { OpenPage } from "../chat/ChatContext";

export enum ZibbyPagePanelTestId {
  Root = "zibby-page-panel",
  Frame = "zibby-page-panel-frame",
  OpenInApp = "zibby-page-panel-open-in-app",
}

export interface ZibbyPagePanelProps {
  page: OpenPage;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
}

/**
 * An internal ZibbyOS page (`open_page`) framed in the chat's side slot (same origin). "Open in app"
 * navigates the main window to wherever the operator has clicked to inside the frame.
 */
export function ZibbyPagePanel({ page, full, onToggleFull, onClose }: ZibbyPagePanelProps) {
  const t = useTranslations("zibby.page.panel");
  const tKind = useTranslations("zibby.panelKind");
  const router = useRouter();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const title = page.title ?? page.path;

  const openInApp = () => {
    let path = page.path;
    try {
      const loc = frameRef.current?.contentWindow?.location;
      // about:blank (not loaded yet) has no app path; anything cross-origin throws.
      if (loc && loc.pathname.startsWith("/") && loc.protocol !== "about:") {
        path = loc.pathname + loc.search;
      }
    } catch {
      // keep the opened path
    }
    router.push(path as Route);
    onClose();
  };

  return (
    <Container data-testid={ZibbyPagePanelTestId.Root} height="100%">
      <Stack fill direction="col" gap="0">
        <ZibbyPanelHeader
          actions={
            <Button
              data-testid={ZibbyPagePanelTestId.OpenInApp}
              intent="ghost"
              onClick={openInApp}
              size="sm"
            >
              {t("openInApp")}
            </Button>
          }
          closeLabel={t("close")}
          full={full}
          fullLabel={full ? t("backToChat") : t("full")}
          icon="doc"
          kind={tKind("page")}
          onClose={onClose}
          onToggleFull={onToggleFull}
          title={title}
        />
        <Container grow minHeight="0" position="relative">
          <iframe
            data-testid={ZibbyPagePanelTestId.Frame}
            height="100%"
            ref={frameRef}
            src={page.path}
            title={title}
            width="100%"
          />
        </Container>
      </Stack>
    </Container>
  );
}
