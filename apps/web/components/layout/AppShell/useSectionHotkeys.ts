"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Option/Alt+1…N jumps to the Nth header section. Matches `event.code` (on macOS Option+digit
 * yields a special character as `key`) and stays out of the way while typing.
 */
export function useSectionHotkeys(hrefs: readonly string[], enabled = true): void {
  const router = useRouter();
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
      const href = digit ? hrefs[Number(digit) - 1] : undefined;
      if (!href) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }
      event.preventDefault();
      router.push(href as never);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hrefs, enabled, router]);
}
