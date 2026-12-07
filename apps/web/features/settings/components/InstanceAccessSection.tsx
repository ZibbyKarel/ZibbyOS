"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
  Button,
  SettingsNote,
  SettingsPanel,
  SettingsRow,
  StatusBadge,
} from "@zibby/design-system";
import { getInstanceTokenQueryKey, useInstanceTokenQuery } from "../../instance-auth";

export enum InstanceAccessSectionTestId {
  Copy = "instance-token-copy",
  Copied = "instance-token-copied",
  Failed = "instance-token-copy-failed",
}

/**
 * Access → Access to this computer (todo-39). Copies the instance token so a phone can paste it
 * on its Unlock screen (Universal Clipboard). The token is fetched on click, never rendered, and
 * removed from the query cache right after the clipboard write.
 */
export function InstanceAccessSection() {
  const t = useTranslations("settings.instanceAccess");
  const ta = useTranslations("instanceAuth");
  const queryClient = useQueryClient();
  const { refetch } = useInstanceTokenQuery();
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  const copy = async () => {
    setStatus("idle");
    try {
      // A 401/503 leaves `data` empty; `navigator.clipboard` is missing on non-secure origins.
      const { data } = await refetch();
      if (!data) throw new Error("instance token unavailable");
      await navigator.clipboard.writeText(data.token);
      setStatus("copied");
    } catch {
      setStatus("failed");
    } finally {
      queryClient.removeQueries({ queryKey: getInstanceTokenQueryKey() });
    }
  };

  return (
    <SettingsPanel description={t("description")} id="instance-access" title={t("title")}>
      <SettingsRow label={ta("label")}>
        <Button
          data-testid={InstanceAccessSectionTestId.Copy}
          intent="primary"
          onClick={() => void copy()}
          size="sm"
        >
          {t("copy")}
        </Button>
        {status === "copied" && (
          <StatusBadge data-testid={InstanceAccessSectionTestId.Copied} tone="ok">
            {t("copied")}
          </StatusBadge>
        )}
        {status === "failed" && (
          <StatusBadge data-testid={InstanceAccessSectionTestId.Failed} tone="err">
            {t("copyFailed")}
          </StatusBadge>
        )}
      </SettingsRow>
      <SettingsNote>{t("note")}</SettingsNote>
    </SettingsPanel>
  );
}
