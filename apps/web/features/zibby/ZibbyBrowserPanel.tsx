"use client";

import { Container, Stack, Typography, ZibbyPanelHeader } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { type BrowserLiveState, useBrowserLive } from "../browser-live/useBrowserLive";

export enum ZibbyBrowserPanelTestId {
  Root = "zibby-browser-panel",
  Address = "zibby-browser-panel-address",
  Frame = "zibby-browser-panel-frame",
  Empty = "zibby-browser-panel-empty",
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
  const tKind = useTranslations("zibby.panelKind");
  const live = useBrowserLive();
  const view = state ?? live;

  return (
    <Container data-testid={ZibbyBrowserPanelTestId.Root} height="100%">
      <Stack fill direction="col" gap="0">
        <ZibbyPanelHeader
          closeLabel={t("close")}
          full={full}
          fullLabel={full ? t("backToChat") : t("full")}
          icon="globe"
          kind={tKind("browser")}
          meta={
            view.url ? (
              <span data-testid={ZibbyBrowserPanelTestId.Address}>{view.url}</span>
            ) : undefined
          }
          onClose={onClose}
          onToggleFull={onToggleFull}
          title={view.title || t("title")}
        />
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
