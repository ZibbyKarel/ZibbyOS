"use client";

import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Splash } from "@zibby/design-system";
import { useIsEmbedded } from "../../../hooks/useIsEmbedded";

let bootDone = false;
const bootListeners = new Set<() => void>();
const subscribeBoot = (cb: () => void) => {
  bootListeners.add(cb);
  return () => void bootListeners.delete(cb);
};

/** True once the boot splash has left the screen — nothing shown before that is visible. */
export function useBootDone(): boolean {
  return useSyncExternalStore(
    subscribeBoot,
    () => bootDone,
    () => false,
  );
}

function dayPart(hour: number): "morning" | "afternoon" | "evening" {
  return hour < 11 ? "morning" : hour < 18 ? "afternoon" : "evening";
}

export interface BootSplashProps {
  children: ReactNode;
}

/**
 * Shows the DS `Splash` boot screen (bow-tie intro, wordmark, boot steps) once per page load, then fades it out
 * the moment the app is ready. The app renders underneath the whole time, so it
 * warms up while the sequence plays. Within the SPA the splash never replays —
 * it only re-runs on a full reload.
 *
 * `Splash` owns its own minimum-visible timing (the ~2.6s entrance plays out in full before it's even eligible to exit on `ready`), so
 * this wrapper only tracks readiness and unmounts once `Splash` reports its
 * exit fade is done (`onDone`) — it never re-intercepts clicks after that.
 *
 * Today "ready" is hydration (essentially immediate — the `Splash` choreography
 * itself dominates how long the screen shows), but the signal can later be
 * swapped for a slower one (initial data settled, etc.) without touching the
 * rest of the flow.
 */
export function BootSplash({ children }: BootSplashProps) {
  const t = useTranslations();
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState(true);
  const [hour] = useState(() => new Date().getHours());
  // Inside the chat's page panel the host app already booted — no second splash.
  const embedded = useIsEmbedded();
  // Operator decision (2026-11-19): a fixed butler address ("Pane"), not the operator's name.
  const greeting = t(`brand.splashGreeting.${dayPart(hour)}`);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <>
      {children}
      {visible && !embedded && (
        <Splash
          footer={t("loading.footer")}
          greeting={greeting}
          onDone={() => {
            setVisible(false);
            bootDone = true;
            bootListeners.forEach((cb) => cb());
          }}
          ready={ready}
          status={t("common.loading")}
          steps={[
            t("loading.stepAgents"),
            t("loading.stepMemory"),
            t("loading.stepRuns"),
            t("loading.stepBridge"),
            t("loading.stepReady"),
          ]}
        />
      )}
    </>
  );
}
