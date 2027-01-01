"use client";

import {
  Container,
  ProgressRing,
  Row,
  Stack,
  type SubNavLinkComponent,
  TextLink,
  Typography,
} from "@zibby/design-system";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { QueryError } from "../../../components/LoadError/QueryError";
import { AddLinksDialog } from "../../downloads/components/AddLinksDialog";
import { DownloadQueueControls } from "../../downloads/components/DownloadQueueControls";
import { activeEntries, overallEntries, overallProgress } from "../../downloads/downloads";
import {
  useDownloadBatchesQuery,
  useDownloadCollectorQuery,
  useDownloadControlQuery,
} from "../../downloads/queries";
import type { BridgeWidgetProps } from "./registry";
import { useWidgetReport } from "./useWidgetReport";

export enum DownloadsWidgetTestId {
  Files = "downloads-widget-files",
  Active = "downloads-widget-active",
  Collected = "downloads-widget-collected",
  Stopped = "downloads-widget-stopped",
  Top = "downloads-widget-top",
  Summary = "downloads-widget-summary",
}

/**
 * Overall download state: the ring (a link to the Downloads page) with play and stop on top, the
 * active and collected counts below. The header `+` adds links.
 */
export function DownloadsWidget({
  widget,
  adding,
  onAddingChange,
  onEmptyChange,
  onCountChange,
}: BridgeWidgetProps) {
  const t = useTranslations("bridge.widgets.downloads");
  const td = useTranslations("downloads");
  const batches = useDownloadBatchesQuery();
  const collector = useDownloadCollectorQuery();
  const { data: control } = useDownloadControlQuery();
  const list = batches.data ?? [];
  const active = activeEntries(list).length;
  const collected = collector.data?.entries.length ?? 0;
  const overall = overallProgress(overallEntries(list));

  const loading = batches.isPending || collector.isPending;
  const failed = batches.isError || collector.isError;
  // The badge counts active downloads only; collected links keep the widget open without a count.
  useWidgetReport(
    {
      loading,
      count: loading ? undefined : active,
      you: 0,
      failed,
      // A stopped queue keeps the widget open: its play button is here.
      keepOpen: collected > 0 || control?.stopped === true,
    },
    { onEmptyChange, onCountChange },
  );

  if (failed) {
    return (
      <QueryError
        onRetry={() => {
          void batches.refetch();
          void collector.refetch();
        }}
        variant="block"
      />
    );
  }

  return (
    <>
      <Container padding="150">
        <Stack gap="100">
          <Stack
            wrap
            align="center"
            data-testid={DownloadsWidgetTestId.Top}
            direction="row"
            gap="100"
            justify="between"
          >
            <TextLink
              data-testid={DownloadsWidgetTestId.Summary}
              href="/work/downloads"
              linkComponent={Link as SubNavLinkComponent}
            >
              <Row align="center" gap="100">
                <ProgressRing
                  label={td("page.overall")}
                  size={widget.h >= 3 && widget.w >= 3 ? "lg" : "md"}
                  value={overall.ratio * 100}
                />
                <Typography
                  data-testid={DownloadsWidgetTestId.Files}
                  type="note"
                  variant="secondary"
                >
                  {td("page.overallFiles", { done: overall.done, total: overall.total })}
                </Typography>
              </Row>
            </TextLink>
            <DownloadQueueControls compact={widget.w < 4} />
          </Stack>
          {control?.stopped ? (
            <Typography data-testid={DownloadsWidgetTestId.Stopped} tone="warn" type="note">
              {td("page.stopped")}
            </Typography>
          ) : null}
          <Stack wrap direction={widget.w >= 6 ? "row" : "col"} gap="100">
            <Typography data-testid={DownloadsWidgetTestId.Active} type="note" variant="secondary">
              {t("active", { count: active })}
            </Typography>
            <Typography
              data-testid={DownloadsWidgetTestId.Collected}
              type="note"
              variant="secondary"
            >
              {t("collected", { count: collected })}
            </Typography>
          </Stack>
        </Stack>
      </Container>
      <AddLinksDialog
        onAdded={() => onAddingChange?.(false)}
        onClose={() => onAddingChange?.(false)}
        open={adding}
      />
    </>
  );
}
