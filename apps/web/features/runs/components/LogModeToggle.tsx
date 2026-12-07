"use client";

import { SegmentedControl } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useLogMode } from "../useLogMode";

/** Focus / full-log switch for a live-log panel header; shared by every log (see {@link useLogMode}). */
export function LogModeToggle() {
  const t = useTranslations("runs.logMode");
  const [mode, setMode] = useLogMode();
  return (
    <SegmentedControl
      items={[
        { value: "focus", label: t("focus") },
        { value: "full", label: t("full") },
      ]}
      onChange={(m) => setMode(m === "full" ? "full" : "focus")}
      size="sm"
      value={mode}
    />
  );
}
