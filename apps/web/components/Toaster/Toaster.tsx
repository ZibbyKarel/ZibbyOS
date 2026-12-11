"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Container,
  Stack,
  type SubNavLinkComponent,
  TextLink,
  Typography,
  ZibbyToast,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { type Toast, toastBus } from "./toastBus";

const OK_MS = 5000;
const ERROR_MS = 10000;
const MAX_VISIBLE = 3;

export enum ToasterTestId {
  Root = "toaster",
}

/**
 * App-wide toast surface (mounted once in `Providers`). Subscribes to the `toastBus`,
 * which the `QueryClient`'s `MutationCache` `onError` emits to — so a failed write
 * (delete / create / toggle / approve …) is never silent. Bottom-centre stack, newest at
 * the bottom, at most three; success pills stay 5 s, errors 10 s and pause on hover/focus.
 */
export function Toaster() {
  const [toasts, setToasts] = useState<Toast[]>([]);

  // Keep only the newest three — an evicted toast is gone, it never comes back with a fresh timer.
  useEffect(
    () => toastBus.subscribe((toast) => setToasts((prev) => [...prev, toast].slice(-MAX_VISIBLE))),
    [],
  );

  const dismiss = useCallback(
    (id: number) => setToasts((prev) => prev.filter((x) => x.id !== id)),
    [],
  );

  if (toasts.length === 0) return null;

  return (
    // Fixed viewport overlay: `position` is a typed Container prop; the offsets go
    // through Container's `style` passthrough (a component, so no DOM-props lint).
    <Container
      data-testid={ToasterTestId.Root}
      position="fixed"
      style={{ bottom: "1rem", left: "50%", transform: "translateX(-50%)", zIndex: 1000 }}
    >
      <Stack align="center" gap="100">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} onDismiss={dismiss} toast={toast} />
        ))}
      </Stack>
    </Container>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const t = useTranslations("common");
  const tApprovals = useTranslations("approvals");
  const tLog = useTranslations("activityLog");
  const isError = (toast.severity ?? "error") === "error";
  const duration = isError ? ERROR_MS : OK_MS;
  const [paused, setPaused] = useState(false);
  // Time left when paused, so the timer and the CSS time line resume together.
  const remaining = useRef(duration);
  const startedAt = useRef(0);

  useEffect(() => {
    if (paused) return;
    startedAt.current = performance.now();
    const id = setTimeout(() => onDismiss(toast.id), remaining.current);
    return () => {
      clearTimeout(id);
      remaining.current -= performance.now() - startedAt.current;
    };
  }, [paused, onDismiss, toast.id]);

  const message = toast.operatorToken
    ? tApprovals("operatorTokenMissing")
    : (toast.message ?? t("mutationError"));

  return (
    <ZibbyToast
      actionLabel={isError && toast.retry ? t("retry") : undefined}
      closeLabel={t("close")}
      durationMs={duration}
      extra={
        toast.errorTraceId ? (
          <TextLink
            href={`/activity/log?error=${encodeURIComponent(toast.errorTraceId)}`}
            linkComponent={Link as SubNavLinkComponent}
          >
            {tLog("showInLog")}{" "}
            <Typography mono as="span" type="micro" variant="tertiary">
              · {toast.errorTraceId}
            </Typography>
          </TextLink>
        ) : undefined
      }
      message={message}
      onAction={() => {
        toast.retry?.();
        onDismiss(toast.id);
      }}
      onBlur={() => setPaused(false)}
      onClose={() => onDismiss(toast.id)}
      onFocus={() => setPaused(true)}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      tone={isError ? "error" : "ok"}
    />
  );
}
