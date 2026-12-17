"use client";

import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { onRunEvent } from "../../runs/runEvents";

/**
 * Every new approval pops a system notification, so the operator notices something waits on them
 * (an approval always waits for the operator, whatever the autonomy levels). Renders nothing.
 */
export function ApprovalNotifier() {
  const t = useTranslations("autopilot");
  const title = t("approvalNotificationTitle");
  const download = useTranslations("downloads.approval")("notification");

  useEffect(() => {
    if (typeof Notification === "undefined") return;
    if (Notification.permission === "default") void Notification.requestPermission();
    return onRunEvent((event) => {
      if (event.scope !== "activity" || event.kind !== "approval-requested") return;
      if (Notification.permission !== "granted") return;
      const n = new Notification(title, {
        // The summary is English; a download's kind (`refs.status`) has its own sentence.
        body: event.entry?.refs?.status === "download-batch" ? download : event.entry?.summary,
        tag: event.entry?.refs?.approvalId,
      });
      n.onclick = () => window.focus();
    });
  }, [title, download]);

  return null;
}
