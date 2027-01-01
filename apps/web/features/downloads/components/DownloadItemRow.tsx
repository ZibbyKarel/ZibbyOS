"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { type DownloadItem, type DownloadProviderInfo, parseMagnet } from "@zibby/contracts";
import {
  Button,
  Checkbox,
  Container,
  Icon,
  type IconName,
  Progress,
  Stack,
  Tag,
  TextLink,
  Typography,
} from "@zibby/design-system";
import { NavLink } from "../../inbox/components/links";
import { getDesktopOpenPath, getDesktopShowInFolder } from "../../web/desktopWeb";
import { useNow } from "../../../hooks/useNow";
import { apiErrorStatus } from "../../../state/apiErrorStatus";
import { isOperatorTokenError } from "../../../state/operatorToken";
import {
  type DownloadEntry,
  REENCODED_PROVIDERS,
  canResume,
  folderOf,
  formatBytes,
  formatDuration,
  isFinished,
  sizeLabel,
} from "../downloads";
import {
  useCancelDownloadMutation,
  usePauseDownloadMutation,
  useResumeDownloadMutation,
  useRetryDownloadMutation,
} from "../mutations";
import { useDownloadAccountsQuery } from "../queries";
import { LinkRow } from "./LinkRow";

export enum DownloadItemRowTestId {
  Root = "download-item",
  Status = "download-item-status",
  Detail = "download-item-detail",
  Path = "download-item-path",
  Speed = "download-item-speed",
  Restarts = "download-item-restarts",
  Availability = "download-item-availability",
  Reencoded = "download-item-reencoded",
  ErrorLabel = "download-item-error-label",
  Pause = "download-item-pause",
  PauseWarning = "download-item-pause-warning",
  PauseConfirm = "download-item-pause-confirm",
  PauseBack = "download-item-pause-back",
  Resume = "download-item-resume",
  /** Skip: cancels this one file. */
  Cancel = "download-item-cancel",
  Retry = "download-item-retry",
  OpenPage = "download-item-open-page",
  ShowInFolder = "download-item-show-in-folder",
  Problem = "download-item-problem",
  OpenProblem = "download-item-open-problem",
  OpenFile = "download-item-open-file",
}

export interface DownloadItemRowProps extends DownloadEntry {
  providers: readonly DownloadProviderInfo[];
  /** Lists that mix batches name each row's folder. */
  showBatch?: boolean;
  /** Selection, for lists with bulk controls; without `onPick` there is no checkbox. */
  picked?: boolean;
  onPick?: (next: boolean) => void;
}

/** Reasons that mean the file itself is gone or closed, not that the download broke. */
const UNAVAILABLE: ReadonlySet<string> = new Set([
  "not-found",
  "not-public",
  "password-protected",
  "file-changed",
]);
const WEB_LINK = /^https?:\/\//i;

/** The operator-facing problem of an item, or `null` when it has none. */
export function problemOf(item: DownloadItem): "unavailable" | "error" | null {
  if (item.state !== "failed" && item.state !== "needs-operator") return null;
  return item.error && UNAVAILABLE.has(item.error.reason) ? "unavailable" : "error";
}

/**
 * One accepted download on three lines under a lead column (select, favicon, availability):
 * 1. name, problem / restart tags, "percent of size", icon controls;
 * 2. the progress bar, when bytes flow;
 * 3. path (aligned with the name) and state detail on the left, speed and ETA on the right.
 */
export function DownloadItemRow({
  batch,
  item,
  providers,
  showBatch = false,
  picked = false,
  onPick,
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
  const problem = problemOf(item);

  const size = sizeLabel(item, locale, t);
  const showProgress = !isFinished(item) && (state === "downloading" || item.receivedBytes > 0);
  const pct = item.size ? (item.receivedBytes / item.size) * 100 : 0;
  const percent = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 0,
  }).format(Math.min(100, Math.floor(pct)) / 100);
  // More than one file means `path` is a folder: there is no file to open.
  const fileCount = item.fileCount ?? 1;
  // Line 1 aside: a short state note (not while downloading), the files of a folder and the amount.
  const meta = [
    ...(state === "downloading" ? [] : [t(`state.${state}`)]),
    ...(fileCount > 1 ? [t("row.files", { count: fileCount })] : []),
    showProgress && item.size !== null ? t("row.progressOf", { percent, size }) : size,
  ];
  // Only a torrent has peers; it shows them (and its speed) even while nothing flows.
  const { bytesPerSec, peers } = item;
  const eta =
    state === "downloading"
      ? [
          bytesPerSec || peers !== undefined ? `${formatBytes(bytesPerSec ?? 0, locale)}/s` : null,
          peers === undefined ? null : t("row.peers", { count: peers }),
          bytesPerSec && item.size
            ? t("row.remaining", {
                time: formatDuration((item.size - item.receivedBytes) / bytesPerSec),
              })
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;
  // The file may have been saved under a numbered name, `item.name` keeps the asked one.
  const shownName = (item.state === "done" && item.path?.split("/").pop()) || item.name;
  const path = state === "done" && item.path ? item.path : showBatch ? folderOf(batch, item) : null;
  const lastRestart = item.restarts?.at(-1);
  const restartLabel = lastRestart
    ? t("row.restarted", { count: item.restarts?.length ?? 1 })
    : null;
  const restartTag = lastRestart ? (
    <span data-testid={DownloadItemRowTestId.Restarts}>
      {lastRestart.logRef === "unlogged" ? (
        <Tag tone="warn">{restartLabel}</Tag>
      ) : (
        <TextLink
          aria-label={t("row.restartedAria", { count: item.restarts?.length ?? 1 })}
          href={`/activity/log?entry=${encodeURIComponent(lastRestart.logRef)}`}
          linkComponent={NavLink}
        >
          <Tag tone="warn">{restartLabel}</Tag>
        </TextLink>
      )}
    </span>
  ) : null;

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
  } else if (state === "resolving" && parseMagnet(item.url)) {
    detail = t("row.findingPeers");
  }

  // Without resume a broken transfer costs everything received: say so where it shows.
  if (
    detail &&
    provider &&
    !resumes &&
    (state === "waiting" || state === "failed") &&
    (item.error?.reason === "network" || item.error?.reason === "size-mismatch") &&
    // Only when bytes really were lost: a logged restart, or the queue giving up on them.
    (item.restarts?.length || item.error.message.endsWith("cannot resume a broken download"))
  )
    detail = `${detail} · ${t("row.noResume", { name: provider.name })}`;
  const reencoded = REENCODED_PROVIDERS.has(item.providerId);

  const openPath = state === "done" && item.path && fileCount === 1 ? getDesktopOpenPath() : null;
  const showInFolder = state === "done" && item.path ? getDesktopShowInFolder() : null;
  const filePath = item.path ?? "";
  // The desktop resolves to an error text ("" on success); a rejected call has no reason to give.
  const reveal = (run: (path: string) => Promise<string>) =>
    void run(filePath).then(
      (reason) => setOpenProblem(reason ? t("row.openFailed", { reason }) : null),
      () => setOpenProblem(t("row.openFailed", { reason: "" })),
    );

  const params = { id: batch.id, itemId: item.id };
  const variables = { params, body: {} };
  const named = (action: string) => t("row.actionAria", { action, name: shownName });
  const control = (label: string, icon: IconName, testId: string, onClick: () => void) => (
    <Button
      aria-label={named(label)}
      data-testid={testId}
      disabled={busy}
      icon={icon}
      intent="ghost"
      onClick={onClick}
      size="sm"
    />
  );
  const textAction = (label: string, testId: string, onClick: () => void) => (
    <Button data-testid={testId} disabled={busy} intent="ghost" onClick={onClick} size="sm">
      {label}
    </Button>
  );

  const availability = problem ?? "available";
  const name = (
    <Typography truncate size="sm" title={shownName} type="note">
      {shownName}
    </Typography>
  );

  return (
    <Container
      data-testid={`${DownloadItemRowTestId.Root}-${item.id}`}
      padding={["100", "150"]}
      tint={state === "done" ? "done" : undefined}
    >
      <LinkRow
        aside={
          <Typography
            nowrap
            data-testid={DownloadItemRowTestId.Status}
            size="xs"
            type="note"
            variant="tertiary"
          >
            {meta.join(" · ")}
          </Typography>
        }
        label={
          problem || restartTag ? (
            <Stack align="center" direction="row" gap="50">
              {problem ? (
                <span data-testid={DownloadItemRowTestId.ErrorLabel}>
                  <TextLink
                    href={`/activity/log?runRef=${encodeURIComponent(batch.id)}&itemId=${encodeURIComponent(item.id)}`}
                    linkComponent={NavLink}
                  >
                    <Tag tone="bad">{t(`row.${problem}`)}</Tag>
                  </TextLink>
                </span>
              ) : null}
              {restartTag}
            </Stack>
          ) : undefined
        }
        link={
          openPath ? (
            // A local file has no URL: the link only carries the click (6.6), so it truncates like the others.
            <TextLink
              truncate
              aria-label={named(t("row.openFile"))}
              data-testid={DownloadItemRowTestId.OpenFile}
              href="#"
              onClick={(e) => {
                e.preventDefault();
                reveal(openPath);
              }}
            >
              {shownName}
            </TextLink>
          ) : WEB_LINK.test(item.url) ? (
            <TextLink truncate href={item.url} rel="noreferrer" target="_blank">
              {shownName}
            </TextLink>
          ) : (
            name
          )
        }
        providerId={item.providerId}
        select={
          onPick ? (
            <Checkbox checked={picked} label={shownName} onChange={onPick} size="sm" />
          ) : undefined
        }
        status={
          <Icon
            aria-hidden={false}
            aria-label={t(`collector.${availability === "error" ? "unknown" : availability}`)}
            data-testid={DownloadItemRowTestId.Availability}
            name={
              availability === "available" ? "check" : availability === "unavailable" ? "x" : "help"
            }
            role="img"
            size="sm"
            tone={
              availability === "available" ? "ok" : availability === "unavailable" ? "bad" : "faint"
            }
          />
        }
        trailing={
          <Stack align="center" direction="row" gap="25">
            {canPause &&
              control(t("row.pause"), "pause", DownloadItemRowTestId.Pause, () =>
                losesProgress ? setConfirming(true) : pause.mutate(variables),
              )}
            {canResume(item) &&
              control(t("row.resume"), "play", DownloadItemRowTestId.Resume, () =>
                resume.mutate(variables),
              )}
            {canRetry &&
              control(t("row.retry"), "play", DownloadItemRowTestId.Retry, () =>
                retry.mutate(variables),
              )}
            {!isFinished(item) &&
              control(t("row.skip"), "skip", DownloadItemRowTestId.Cancel, () =>
                cancel.mutate(variables),
              )}
            {state === "needs-operator" && item.url.startsWith("https://") ? (
              <TextLink
                aria-label={named(t("row.openPage"))}
                data-testid={DownloadItemRowTestId.OpenPage}
                href={item.url}
                rel="noreferrer"
                target="_blank"
              >
                <Icon name="external" size="sm" />
              </TextLink>
            ) : null}
            {showInFolder &&
              control(t("row.showInFolder"), "folder", DownloadItemRowTestId.ShowInFolder, () =>
                reveal(showInFolder),
              )}
          </Stack>
        }
      >
        {showProgress ? (
          <Progress
            height="50"
            label={t("row.progressAria", { name: shownName })}
            pulse={state === "downloading"}
            tone={state === "downloading" ? "ink" : "idle"}
            value={pct}
          />
        ) : null}
        {reencoded ? (
          <Typography
            data-testid={DownloadItemRowTestId.Reencoded}
            size="xs"
            type="note"
            variant="tertiary"
          >
            {t("reencoded")}
          </Typography>
        ) : null}
        {path || detail || eta ? (
          <Stack align="center" direction="row" gap="100" justify="between">
            <Container grow minW0>
              <Stack wrap align="center" direction="row" gap="100">
                {path ? (
                  <Container minW0>
                    <Typography
                      truncate
                      data-testid={DownloadItemRowTestId.Path}
                      size="xs"
                      title={path}
                      type="note"
                      variant="tertiary"
                    >
                      {path}
                    </Typography>
                  </Container>
                ) : null}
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
              </Stack>
            </Container>
            {eta ? (
              <Typography
                nowrap
                data-testid={DownloadItemRowTestId.Speed}
                size="xs"
                type="note"
                variant="tertiary"
              >
                {eta}
              </Typography>
            ) : null}
          </Stack>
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
            {textAction(t("row.pauseAnyway"), DownloadItemRowTestId.PauseConfirm, () => {
              setConfirming(false);
              pause.mutate(variables);
            })}
            {textAction(t("row.keep"), DownloadItemRowTestId.PauseBack, () => setConfirming(false))}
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
      </LinkRow>
    </Container>
  );
}
