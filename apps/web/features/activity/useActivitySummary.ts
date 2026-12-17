"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import type { ActivityEntry } from "@zibby/contracts";

/** The catalog looked up by a code that comes from the API, so its keys are not known statically. */
interface LooseTranslator {
  (key: string, values?: Record<string, string | number>): string;
  has(key: string): boolean;
  raw(key: string): unknown;
}

type Summarised = Pick<ActivityEntry, "summary" | "summaryKey" | "summaryParams">;

/**
 * The sentence to show for an activity entry: its `summaryKey` translated (with `summaryParams`)
 * when the `activitySummary` catalog knows the code, otherwise the English `summary` the entry
 * always carries (older entries, or codes this build has no text for).
 */
export function useActivitySummary() {
  const t = useTranslations("activitySummary") as unknown as LooseTranslator;
  return useCallback(
    ({ summary, summaryKey, summaryParams }: Summarised) => {
      try {
        // `has` also accepts inherited names (`toString`) and whole groups: only a text counts.
        if (!summaryKey || !t.has(summaryKey) || typeof t.raw(summaryKey) !== "string")
          return summary;
        const text = t(summaryKey, summaryParams ?? {});
        // next-intl answers a message it could not format with the key's own path.
        return text === `activitySummary.${summaryKey}` ? summary : text;
      } catch {
        // A missing or mistyped placeholder must not blank the feed.
        return summary;
      }
    },
    [t],
  );
}
