"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { DownloadProviderInfo } from "@zibby/contracts";
import {
  Button,
  Container,
  MenuButton,
  Progress,
  Stack,
  StatusDot,
  Tag,
  TextLink,
  Typography,
} from "@zibby/design-system";
import { getDesktopOpenPath, getDesktopShowInFolder } from "../../web/desktopWeb";
import { useNow } from "../../../hooks/useNow";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import {
  type DownloadEntry,
  STATE_TONE,
  formatBytes,
  formatDuration,
  isFinished,
} from "../downloads";
import {
  useCancelDownloadMutation,
  usePauseDownloadMutation,
  useResumeDownloadMutation,
  useRetryDownloadMutation,
} from "../mutations";
import { useDownloadAccountsQuery } from "../queries";
import { ProviderIcon } from "./ProviderIcon";

export enum DownloadItemRowTestId {
  Root = "download-item",
  Position = "download-item-position",
  Status = "download-item-status",
  Detail = "download-item-detail",
  Pause = "download-item-pause",
  PauseWarning = "download-item-pause-warning",
  PauseConfirm = "download-item-pause-confirm",
  PauseBack = "download-item-pause-back",
  Resume = "download-item-resume",
  Cancel = "download-item-cancel",
  Retry = "download-item-retry",
  Problem = "download-item-problem",
  OpenProblem = "download-item-open-problem",
  OpenFile = "download-item-open-file",
}

export interface DownloadItemRowProps extends DownloadEntry {
  providers: readonly DownloadProviderInfo[];
  /** Place in the queue (1 = next); only for items that wait for their turn. */
  position?: number;
  /** Lists that mix batches name each row's batch. */
  showBatch?: boolean;
}

/** One accepted download: where it stands and what the operator can do about it. */
export function DownloadItemRow({
  batch,
  item,
  providers,
  position,
  showBatch = false,
}: DownloadItemRowProps) {
  const t = useTranslations("downloads");
  const tApprovals = useTranslations("approvals");
  const locale = useLocale();
  const pause = usePauseDownloadMutation();
  const resume = useResumeDownloadMutation();
  const cancel = useCancelDownloadMutation();
  const retry = useRetryDownloadMutation();
  const [confirming, setConfirming] = useState(false);
  const [openProblem, setOpenProblem] = useState<string | null>(null);
  const { data: accounts = [] } = useDownloadAccountsQuery();
  const until = item.state === "waiting" ? item.wait?.until : null;
  const now = useNow(until ? 1_000 : 60_000);

  const { state } = item;
  const provider = providers.find((p) => p.id === item.providerId);
  const running = state === "downloading" || state === "resolving";
  const canPause = running || state === "queued" || state === "waiting";
  const canRetry =
    item.acceptedAt !== null &&
    (state === "failed" || state === "cancelled" || state === "needs-operator");
  const account = accounts.find((a) => a.providerId === item.providerId);
  // Resuming is promised only when it is proven; unknown provider = assume the worst.
  const resumes =
    provider?.resumable === true || (account?.mode === "account" && account.resume === "verified");
  const losesProgress = !resumes && (running || item.receivedBytes > 0);
  const busy = pause.isPending || resume.isPending || cancel.isPending || retry.isPending;
  const error = pause.error ?? resume.error ?? cancel.error ?? retry.error;

  const size =
    item.size === null
      ? t(isFinished(item) ? "unknownSize" : "sizePending")
      : formatBytes(item.size, locale);
  const showProgress = !isFinished(item) && (state === "downloading" || item.receivedBytes > 0);
  const pct = item.size ? (item.receivedBytes / item.size) * 100 : 0;
  const meta = [
    t(`state.${state}`),
    provider?.name ?? item.providerId,
    showProgress && item.size !== null
      ? t("row.received", { received: formatBytes(item.receivedBytes, locale), size })
      : size,
    ...(state === "downloading" && item.bytesPerSec
      ? [
          `${formatBytes(item.bytesPerSec, locale)}/s`,
          ...(item.size
            ? [
                t("row.remaining", {
                  time: formatDuration((item.size - item.receivedBytes) / item.bytesPerSec),
                }),
              ]
            : []),
        ]
      : []),
    // A single-file batch is titled by its file, which the row already names.
    ...(showBatch && batch.title !== item.name ? [batch.title] : []),
  ];

  let detail: string | null = null;
  if (state === "waiting" && item.wait) {
    const left = until ? (Date.parse(until) - now) / 1000 : null;
    detail = [
      t(`reason.${item.wait.reason}`),
      left === null
        ? null
        : left > 0
          ? t("row.retryIn", { time: formatDuration(left) })
          : t("row.retryNow"),
    ]
      .filter(Boolean)
      .join(" · ");
  } else if (state === "failed" || state === "needs-operator") {
    detail = item.error ? t(`reason.${item.error.reason}`) : null;
  } else if (state === "cancelled") {
    detail = t(`reason.${item.error?.reason ?? "operator"}`);
  } else if (state === "done" && item.path) {
    detail = t("row.savedTo", { path: item.path });
  }

  // Hosts of a url that does not parse are shown as-is.
  const host = (() => {
    try {
      return new URL(item.url).host;
    } catch {
      return item.url;
    }
  })();
  const label = `${host} #${batch.items.findIndex((i) => i.id === item.id) + 1}`;
  const openPath = state === "done" && item.path ? getDesktopOpenPath() : null;
  const showInFolder = openPath ? getDesktopShowInFolder() : null;
  const filePath = item.path ?? "";
  // The desktop resolves to an error text ("" on success); a rejected call has no reason to give.
  const reveal = (run: (path: string) => Promise<string>) =>
    void run(filePath).then(
      (reason) => setOpenProblem(reason ? t("row.openFailed", { reason }) : null),
      () => setOpenProblem(t("row.openFailed", { reason: "" })),
    );

  const params = { id: batch.id, itemId: item.id };
  const variables = { params, body: {} };
  const named = (action: string) => t("row.actionAria", { action, name: label });
  const action = (label: string, testId: string, onClick: () => void) => (
    <Button
      aria-label={named(label)}
      data-testid={testId}
      disabled={busy}
      intent="ghost"
      onClick={onClick}
      size="sm"
    >
      {label}
    </Button>
  );

  return (
    <Container data-testid={`${DownloadItemRowTestId.Root}-${item.id}`} padding={["100", "150"]}>
      <Stack direction="col" gap="75">
        <Stack align="start" direction="row" gap="100">
          <span aria-hidden>
            <StatusDot pulse={running} size="75" tone={STATE_TONE[state]} />
          </span>
          <Container grow minW0>
            <Stack direction="col" gap="25">
              <Stack align="center" direction="row" gap="75">
                <ProviderIcon providerId={item.providerId} />
                <Typography
                  wrapAnywhere
                  data-testid={DownloadItemRowTestId.Status}
                  size="xs"
                  type="note"
                  variant="tertiary"
                >
                  {meta.join(" · ")}
                </Typography>
              </Stack>
              {detail ? (
                <Typography
                  wrapAnywhere
                  data-testid={DownloadItemRowTestId.Detail}
                  size="xs"
                  tone={state === "failed" ? "bad" : undefined}
                  type="note"
                  variant="secondary"
                >
                  {detail}
                </Typography>
              ) : null}
              {state === "needs-operator" && item.url.startsWith("https://") ? (
                <TextLink href={item.url} rel="noreferrer" target="_blank">
                  <Typography as="span" size="xs" type="note">
                    {t("row.openPage")}
                  </Typography>
                </TextLink>
              ) : null}
            </Stack>
          </Container>
          {position !== undefined ? (
            <span data-testid={DownloadItemRowTestId.Position}>
              <Tag tone="neutral">{t("row.position", { position })}</Tag>
            </span>
          ) : null}
        </Stack>
        {showProgress ? (
          <Progress
            height="50"
            label={t("row.progressAria", { name: label })}
            pulse={state === "downloading"}
            tone={state === "downloading" ? "ink" : "idle"}
            value={pct}
          />
        ) : null}
        {confirming ? (
          <Stack wrap align="center" direction="row" gap="100">
            <Typography
              data-testid={DownloadItemRowTestId.PauseWarning}
              role="alert"
              size="xs"
              tone="warn"
              type="note"
            >
              {t("row.pauseWarning")}
            </Typography>
            {action(t("row.pauseAnyway"), DownloadItemRowTestId.PauseConfirm, () => {
              setConfirming(false);
              pause.mutate(variables);
            })}
            {action(t("row.keep"), DownloadItemRowTestId.PauseBack, () => setConfirming(false))}
          </Stack>
        ) : canPause || state === "paused" || canRetry || !isFinished(item) ? (
          <Stack wrap direction="row" gap="75" justify="end">
            {canPause &&
              action(t("row.pause"), DownloadItemRowTestId.Pause, () =>
                losesProgress ? setConfirming(true) : pause.mutate(variables),
              )}
            {state === "paused" &&
              action(t("row.resume"), DownloadItemRowTestId.Resume, () => resume.mutate(variables))}
            {canRetry &&
              action(t("row.retry"), DownloadItemRowTestId.Retry, () => retry.mutate(variables))}
            {!isFinished(item) &&
              action(t("row.cancel"), DownloadItemRowTestId.Cancel, () => cancel.mutate(variables))}
          </Stack>
        ) : null}
        {openPath ? (
          <Stack align="center" direction="row" gap="75" justify="end">
            {action(t("row.openFile"), DownloadItemRowTestId.OpenFile, () => reveal(openPath))}
            {showInFolder ? (
              <MenuButton
                ariaLabel={t("row.moreActions")}
                items={[
                  {
                    id: "open-folder",
                    label: t("row.openFolder"),
                    onSelect: () => reveal(showInFolder),
                  },
                ]}
                size="sm"
              />
            ) : null}
          </Stack>
        ) : null}
        {openProblem ? (
          <Typography
            wrapAnywhere
            data-testid={DownloadItemRowTestId.OpenProblem}
            role="alert"
            size="xs"
            tone="bad"
            type="note"
          >
            {openProblem}
          </Typography>
        ) : null}
        {error ? (
          <Typography
            wrapAnywhere
            data-testid={DownloadItemRowTestId.Problem}
            role="alert"
            size="xs"
            tone="bad"
            type="note"
          >
            {isOperatorTokenError(error)
              ? tApprovals("operatorTokenMissing")
              : apiErrorStatus(error) === 409
                ? t("row.conflict")
                : apiErrorStatus(error) === 404
                  ? t("row.missing")
                  : t("row.failed")}
          </Typography>
        ) : null}
      </Stack>
    </Container>
  );
}
