"use client";

import { useTranslations } from "next-intl";
import {
  DownloadAccountsPanel,
  downloadAccountPanelId,
} from "../../downloads/components/DownloadAccountsPanel";
import { useDownloadAccountsQuery } from "../../downloads/queries";
import { MachineSection } from "../components/MachineSection";
import { RuntimePanels } from "../components/RuntimePanels";
import { SettingsPage } from "../components/SettingsPage";

/** `/system/settings/runtime` — this machine, schedulers, limits. */
export function RuntimePage() {
  const t = useTranslations("settings");
  const tr = useTranslations("settings.runtimeGroups");
  const ta = useTranslations("downloads.account");
  const { data: accounts = [] } = useDownloadAccountsQuery();
  return (
    <SettingsPage
      panels={[
        { id: "machine", label: t("machine.title") },
        { id: "schedulers", label: tr("schedulers") },
        { id: "limits", label: tr("limits") },
        ...accounts.map((a) => ({
          id: downloadAccountPanelId(a.providerId),
          label: ta("title", { name: a.providerName }),
        })),
      ]}
      section="runtime"
    >
      <MachineSection />
      <RuntimePanels />
      <DownloadAccountsPanel />
    </SettingsPage>
  );
}
