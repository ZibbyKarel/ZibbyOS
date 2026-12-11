"use client";

import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Button, Dialog, Progress, Stack, Typography } from "@zibby/design-system";
import { useBootDone } from "../../components/layout/BootSplash/BootSplash";
import { useLiveRuns } from "../runs/useLiveRuns";
import { useIsRemoteMode } from "../remote";
import {
  type DesktopUpdateBridge,
  type DesktopUpdateState,
  getDesktopUpdate,
} from "./desktopUpdate";

export enum DesktopUpdateHostTestId {
  Notes = "desktop-update-notes",
  Runs = "desktop-update-runs",
  Progress = "desktop-update-progress",
  Error = "desktop-update-error",
  Install = "desktop-update-install",
  Later = "desktop-update-later",
  Skip = "desktop-update-skip",
}

const subscribeNever = () => () => {};
const NOTES_LIMIT = 600;
/** Only these die with a restart (mirrors BUSY_STATUSES in apps/desktop/src/updater/activeRuns.ts). */
const STOPPED_BY_RESTART = new Set(["running", "pending"]);

/**
 * ZibbyOS.app's update prompt, in the app instead of a native box. Mounted once in the shell;
 * renders nothing outside the desktop app (no `window.zibbyDesktop.update`). Acknowledging the
 * offer tells main not to fall back to its native dialog.
 */
export function DesktopUpdateHost(): ReactNode {
  // After hydration only: the server render has no bridge (same pattern as useDesktopBridge).
  const hydrated = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  const bridge = hydrated ? getDesktopUpdate() : null;
  return bridge ? <UpdatePrompt bridge={bridge} /> : null;
}

function UpdatePrompt({ bridge }: { bridge: DesktopUpdateBridge }) {
  const t = useTranslations("desktopUpdate");
  const tc = useTranslations("common");
  const [state, setState] = useState<DesktopUpdateState>({ status: "idle" });
  const [dismissed, setDismissed] = useState(false);
  const remote = useIsRemoteMode();
  const booted = useBootDone();
  const busyRuns = useLiveRuns().filter((r) => STOPPED_BY_RESTART.has(r.status)).length;

  useEffect(
    () =>
      bridge.onState((next) => {
        setState(next);
        setDismissed(false);
      }),
    [bridge],
  );

  // Ack only once the offer can be seen: the boot splash covers it, and an ack switches off
  // main's native fallback.
  useEffect(() => {
    if (booted && state.status === "available") bridge.ack();
  }, [booted, bridge, state]);

  if (!booted || state.status === "idle" || dismissed) return null;
  const version = state.version ?? "";
  const close = () => setDismissed(true);

  if (state.status === "available") {
    const notes = state.notes?.trim();
    return (
      <Dialog
        open
        actions={
          <>
            <Button
              data-testid={DesktopUpdateHostTestId.Skip}
              intent="ghost"
              onClick={() => bridge.intent("skip")}
            >
              {t("skip")}
            </Button>
            <Button
              data-testid={DesktopUpdateHostTestId.Later}
              intent="ghost"
              onClick={() => bridge.intent("later")}
            >
              {t("later")}
            </Button>
            <Button
              data-testid={DesktopUpdateHostTestId.Install}
              intent="primary"
              onClick={() => bridge.intent("install")}
            >
              {t("install")}
            </Button>
          </>
        }
        closeLabel={tc("close")}
        onClose={() => bridge.intent("later")}
        title={t("title", { version })}
        width="md"
      >
        <Stack direction="col" gap="200">
          {notes && (
            // One line per paragraph: plain text, line breaks kept (no Markdown, no HTML).
            <Stack data-testid={DesktopUpdateHostTestId.Notes} direction="col" gap="50">
              {(notes.length > NOTES_LIMIT ? `${notes.slice(0, NOTES_LIMIT)}…` : notes)
                .split("\n")
                .filter((line) => line.trim())
                .map((line, i) => (
                  <Typography key={i} type="note">
                    {line}
                  </Typography>
                ))}
            </Stack>
          )}
          {!remote && busyRuns > 0 && (
            <Typography data-testid={DesktopUpdateHostTestId.Runs} tone="warn" type="note">
              {t("runsStopped", { count: busyRuns })}
            </Typography>
          )}
        </Stack>
      </Dialog>
    );
  }

  if (state.status === "downloading") {
    const percent = Math.round((state.progress ?? 0) * 100);
    return (
      <Dialog
        open
        closeLabel={tc("close")}
        description={t("downloadingBody")}
        onClose={close}
        title={t("downloadingTitle", { version })}
        width="md"
      >
        <Progress
          data-testid={DesktopUpdateHostTestId.Progress}
          label={t("progress", { percent })}
          value={percent}
        />
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      actions={
        <Button intent="ghost" onClick={close}>
          {tc("close")}
        </Button>
      }
      closeLabel={tc("close")}
      onClose={close}
      title={t(state.status === "ready" ? "readyTitle" : "errorTitle", { version })}
      width="md"
    >
      {state.status === "ready" ? (
        <Typography type="note">{t("readyBody")}</Typography>
      ) : (
        <Typography data-testid={DesktopUpdateHostTestId.Error} tone="bad" type="note">
          {state.error ? t("errorBody", { error: state.error }) : t("errorFallback")}
        </Typography>
      )}
    </Dialog>
  );
}
