"use client";

import { useTranslations } from "next-intl";
import {
  DownloadAccountsPanel,
  downloadAccountPanelId,
} from "../../downloads/components/DownloadAccountsPanel";
import { useDownloadAccountsQuery } from "../../downloads/queries";
import { MachineSection } from "../components/MachineSection";
import { RecipesRepoPanel } from "../components/RecipesRepoPanel";
import { RuntimePanels } from "../components/RuntimePanels";
import { SettingsPage } from "../components/SettingsPage";

/** `/system/settings/runtime` — this machine, schedulers, limits. */
export function RuntimePage() {
  const t = useTranslations("settings");
  const tr = useTranslations("settings.runtimeGroups");
  const tsync = useTranslations("recipesSync");
  const ta = useTranslations("downloads.account");
  const { data: accounts = [] } = useDownloadAccountsQuery();
  return (
    <SettingsPage
      panels={[
        { id: "machine", label: t("machine.title") },
        { id: "recipes", label: tsync("panel.title") },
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
      <RecipesRepoPanel />
      <RuntimePanels />
      <DownloadAccountsPanel />
    </SettingsPage>
  );
}
