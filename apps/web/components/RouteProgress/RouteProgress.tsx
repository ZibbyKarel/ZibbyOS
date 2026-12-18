"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Container, Progress } from "@zibby/design-system";

/** Flash guard: instant navigations never show the bar. */
const SHOW_DELAY_MS = 120;
/** The bar never outlives a navigation that produced no route change. */
const SAFETY_TIMEOUT_MS = 10_000;

/** Whether a click on `anchor` starts an in-app navigation to a different page. */
export function shouldStartFor(
  event: MouseEvent,
  anchor: HTMLAnchorElement,
  current: URL,
): boolean {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return false;
  }
  if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) {
    return false;
  }
  const target = new URL(anchor.href, current);
  if (target.origin !== current.origin) return false;
  return target.pathname + target.search !== current.pathname + current.search;
}

/** Thin indeterminate bar at the top of the window while a route transition is in flight.
 *  Starts on an internal link click / back-forward, stops when the route changes. */
export function RouteProgress() {
  const t = useTranslations("common");
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const routeKey = pathname + (search ? `?${search}` : "");
  const routeKeyRef = useRef(routeKey);
  // Route key the bar was shown for: a route change hides it without an effect setState.
  const [shownFor, setShownFor] = useState<string | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const stop = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setShownFor(null);
  };

  useEffect(() => {
    routeKeyRef.current = routeKey;
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }, [routeKey]);

  useEffect(() => {
    const start = () => {
      if (timers.current.length > 0) return;
      timers.current = [
        setTimeout(() => setShownFor(routeKeyRef.current), SHOW_DELAY_MS),
        setTimeout(stop, SAFETY_TIMEOUT_MS),
      ];
    };
    const onClick = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (
        anchor instanceof HTMLAnchorElement &&
        shouldStartFor(event, anchor, new URL(location.href))
      ) {
        start();
      }
    };
    const onPopState = () => {
      if (location.pathname + location.search !== routeKeyRef.current) start();
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
      timers.current.forEach(clearTimeout);
      timers.current = [];
    };
  }, []);

  if (shownFor !== routeKey) return null;
  return (
    <Container left="0" position="fixed" right="0" top="0" zIndex={1000}>
      <Progress indeterminate height="25" label={t("loadingPage")} />
    </Container>
  );
}
