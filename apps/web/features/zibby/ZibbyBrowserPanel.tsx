"use client";

import { Button, Container, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { type BrowserLiveState, useBrowserLive } from "../browser-live/useBrowserLive";

export enum ZibbyBrowserPanelTestId {
  Root = "zibby-browser-panel",
  Address = "zibby-browser-panel-address",
  Title = "zibby-browser-panel-title",
  Frame = "zibby-browser-panel-frame",
  Empty = "zibby-browser-panel-empty",
  Expand = "zibby-browser-panel-expand",
  Close = "zibby-browser-panel-close",
}

export interface ZibbyBrowserPanelProps {
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
  /** Test seam: a fixed view state instead of the SSE subscription. */
  state?: BrowserLiveState;
}

/**
 * Side-panel mirror of the headless browser Zibby drives: the latest screencast frame plus the
 * active tab's address and title. Read-only (no input forwarding) — the operator watches.
 */
export function ZibbyBrowserPanel({ full, onToggleFull, onClose, state }: ZibbyBrowserPanelProps) {
  const t = useTranslations("zibby.browser.panel");
  const live = useBrowserLive();
  const view = state ?? live;

  return (
    <Container data-testid={ZibbyBrowserPanelTestId.Root} height="100%">
      <Stack fill direction="col" gap="0">
        <Container padding={["75", "100"]}>
          <Stack align="center" direction="row" gap="75">
            <Container grow minW0>
              <Typography
                truncate
                data-testid={ZibbyBrowserPanelTestId.Address}
                size="sm"
                type="note"
                variant="secondary"
              >
                {view.url || t("title")}
              </Typography>
            </Container>
            <Button
              aria-label={full ? t("backToChat") : t("full")}
              data-testid={ZibbyBrowserPanelTestId.Expand}
              icon={full ? "arrow" : "expand"}
              intent="ghost"
              onClick={onToggleFull}
              size="sm"
              title={full ? t("backToChat") : t("full")}
            />
            <Button
              aria-label={t("close")}
              data-testid={ZibbyBrowserPanelTestId.Close}
              icon="x"
              intent="ghost"
              onClick={onClose}
              size="sm"
              title={t("close")}
            />
          </Stack>
        </Container>
        {view.title && (
          <Container padding={["0", "100", "50", "100"]}>
            <Typography
              truncate
              data-testid={ZibbyBrowserPanelTestId.Title}
              size="xs"
              type="note"
              variant="tertiary"
            >
              {view.title}
            </Typography>
          </Container>
        )}
        <Container grow minHeight="0" overflow="auto" padding={["0", "100", "100", "100"]}>
          {view.frame ? (
            // eslint-disable-next-line @next/next/no-img-element -- a live screencast data URL, no optimisation wanted
            <img
              alt={view.title || t("title")}
              data-testid={ZibbyBrowserPanelTestId.Frame}
              src={view.frame}
            />
          ) : (
            <Typography
              data-testid={ZibbyBrowserPanelTestId.Empty}
              size="sm"
              type="note"
              variant="tertiary"
            >
              {view.status === "offline" ? t("offline") : t("waiting")}
            </Typography>
          )}
        </Container>
        {view.frame && view.status === "offline" && (
          <Container padding={["0", "100", "75", "100"]}>
            <Typography size="xs" type="note" variant="tertiary">
              {t("offline")}
            </Typography>
          </Container>
        )}
      </Stack>
    </Container>
  );
}
