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
import { activeEntries, overallEntries, overallProgress } from "../../downloads/downloads";
import { useDownloadBatchesQuery, useDownloadCollectorQuery } from "../../downloads/queries";
import type { BridgeWidgetProps } from "./registry";
import { useWidgetReport } from "./useWidgetReport";

export enum DownloadsWidgetTestId {
  Files = "downloads-widget-files",
  Active = "downloads-widget-active",
  Collected = "downloads-widget-collected",
}

/** Overall download state: the same ring as the Downloads page, active and collected counts. */
export function DownloadsWidget({ onEmptyChange, onCountChange }: BridgeWidgetProps) {
  const t = useTranslations("bridge.widgets.downloads");
  const td = useTranslations("downloads");
  const batches = useDownloadBatchesQuery();
  const collector = useDownloadCollectorQuery();
  const list = batches.data ?? [];
  const active = activeEntries(list).length;
  const collected = collector.data?.entries.length ?? 0;
  const overall = overallProgress(overallEntries(list));

  useWidgetReport(
    {
      loading: batches.isPending,
      count: batches.isPending ? undefined : active + collected,
      you: 0,
    },
    { onEmptyChange, onCountChange },
  );

  return (
    <Container padding="150">
      <Stack gap="100">
        <Row align="center" gap="100">
          <ProgressRing label={td("page.overall")} size="lg" value={overall.ratio * 100} />
          <Typography data-testid={DownloadsWidgetTestId.Files} type="note" variant="secondary">
            {td("page.overallFiles", { done: overall.done, total: overall.total })}
          </Typography>
        </Row>
        <Typography data-testid={DownloadsWidgetTestId.Active} type="note" variant="secondary">
          {t("active", { count: active })}
        </Typography>
        <Typography data-testid={DownloadsWidgetTestId.Collected} type="note" variant="secondary">
          {t("collected", { count: collected })}
        </Typography>
        <TextLink href="/work/downloads" linkComponent={Link as SubNavLinkComponent}>
          {t("open")}
        </TextLink>
      </Stack>
    </Container>
  );
}
