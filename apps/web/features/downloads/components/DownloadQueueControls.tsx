"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Stack, Typography } from "@zibby/design-system";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { stopLosesProgress } from "../downloads";
import { useSetDownloadControlMutation } from "../mutations";
import {
  useDownloadBatchesQuery,
  useDownloadControlQuery,
  useDownloadProvidersQuery,
} from "../queries";

export enum DownloadQueueControlsTestId {
  Start = "downloads-start",
  Stop = "downloads-stop",
  StopConfirm = "downloads-stop-confirm",
  StopBack = "downloads-stop-back",
}

export interface DownloadQueueControlsProps {
  /** Icon-only play and stop, for narrow places. */
  compact?: boolean;
}

/** Play and stop of the whole queue; a stop that loses progress asks first. */
export function DownloadQueueControls({ compact = false }: DownloadQueueControlsProps) {
  const t = useTranslations("downloads");
  const tApprovals = useTranslations("approvals");
  const { data: batches = [] } = useDownloadBatchesQuery();
  const { data: providers = [] } = useDownloadProvidersQuery();
  const { data: control } = useDownloadControlQuery();
  const setControl = useSetDownloadControlMutation();
  const [confirming, setConfirming] = useState(false);

  const stopped = control?.stopped === true;
  const setStopped = (value: boolean) => {
    setConfirming(false);
    setControl.mutate({ body: { stopped: value } });
  };
  // Without a text the button is icon-only and needs its name spelled out.
  const named = (label: string) => (compact ? { "aria-label": label } : { children: label });

  return (
    <Stack wrap align="center" direction="row" gap="100">
      {confirming ? (
        <>
          <Typography role="alert" size="xs" tone="warn" type="note">
            {t("page.stopWarning")}
          </Typography>
          <Button
            data-testid={DownloadQueueControlsTestId.StopConfirm}
            disabled={setControl.isPending}
            intent="ghost"
            onClick={() => setStopped(true)}
            size="sm"
          >
            {t("page.stopAnyway")}
          </Button>
          <Button
            data-testid={DownloadQueueControlsTestId.StopBack}
            intent="ghost"
            onClick={() => setConfirming(false)}
            size="sm"
          >
            {t("page.stopBack")}
          </Button>
        </>
      ) : (
        <>
          <Button
            data-testid={DownloadQueueControlsTestId.Start}
            disabled={!stopped || setControl.isPending}
            icon="play"
            intent="ghost"
            onClick={() => setStopped(false)}
            size="sm"
            {...named(t("page.startDownloads"))}
          />
          <Button
            data-testid={DownloadQueueControlsTestId.Stop}
            disabled={control === undefined || stopped || setControl.isPending}
            icon="stop"
            intent="ghost"
            onClick={() =>
              stopLosesProgress(batches, providers) ? setConfirming(true) : setStopped(true)
            }
            size="sm"
            {...named(t("page.stopAll"))}
          />
        </>
      )}
      {setControl.error ? (
        <Typography role="alert" size="xs" tone="bad" type="note">
          {isOperatorTokenError(setControl.error)
            ? tApprovals("operatorTokenMissing")
            : t("row.failed")}
        </Typography>
      ) : null}
    </Stack>
  );
}
