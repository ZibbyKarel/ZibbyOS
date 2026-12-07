"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  Button,
  SettingsNote,
  SettingsPanel,
  SettingsRow,
  StatusBadge,
} from "@zibby/design-system";
import { useInstanceTokenQuery } from "../../instance-auth";

export enum InstanceAccessSectionTestId {
  Copy = "instance-token-copy",
  Copied = "instance-token-copied",
}

/**
 * Access → Access to this computer (todo-39). Copies the instance token so a phone can paste it
 * on its Unlock screen (Universal Clipboard). The token is fetched on click and never rendered.
 */
export function InstanceAccessSection() {
  const t = useTranslations("settings.instanceAccess");
  const ta = useTranslations("instanceAuth");
  const { refetch } = useInstanceTokenQuery();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    setCopied(false);
    const { data } = await refetch();
    if (!data) return;
    await navigator.clipboard.writeText(data.token);
    setCopied(true);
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
        {copied && (
          <StatusBadge data-testid={InstanceAccessSectionTestId.Copied} tone="ok">
            {t("copied")}
          </StatusBadge>
        )}
      </SettingsRow>
      <SettingsNote>{t("note")}</SettingsNote>
    </SettingsPanel>
  );
}
