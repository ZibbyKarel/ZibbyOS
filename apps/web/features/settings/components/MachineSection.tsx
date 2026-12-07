"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { SettingsPanel, SettingsRow, TextInputField } from "@zibby/design-system";
import type { MachineConfig } from "@zibby/contracts";
import { useMachineConfigQuery, useUpdateMachineConfigMutation } from "../../machine";
import { useDraftPanel, useSettingsReadOnly } from "../draft/SettingsDraftProvider";
import { KeepAwakeRow } from "./KeepAwakeRow";
import { PanelActions } from "./PanelActions";

/** Testids for the per-machine config editor (the screen + tests select via these). */
export enum MachineSectionTestId {
  CloneRoot = "machine-clone-root",
  GeneratedRoot = "machine-generated-root",
  VaultPath = "machine-vault-path",
}

/**
 * THIS machine's per-machine config — `cloneRoot` (where ZIBBY clones a
 * project when it is not already present) and `generatedRoot` (where run deliverables land). Per-machine and never synced; keep-awake
 * is a per-browser switch that applies instantly (no draft).
 */
export function MachineSection() {
  const { data: config } = useMachineConfigQuery();
  if (!config) return null;
  // Remount the editor when the persisted config changes so local state reseeds.
  return (
    <MachineEditor
      config={config}
      key={`${config.cloneRoot}|${config.generatedRoot}|${config.vaultPath ?? ""}`}
    />
  );
}

function MachineEditor({ config }: { config: MachineConfig }) {
  const t = useTranslations("settings");
  const readOnly = useSettingsReadOnly();
  const setConfig = useUpdateMachineConfigMutation();
  const [cloneRoot, setCloneRoot] = useState(config.cloneRoot);
  const [generatedRoot, setGeneratedRoot] = useState(config.generatedRoot);

  const [vaultPath, setVaultPath] = useState(config.vaultPath ?? "");

  const trimmed = cloneRoot.trim();
  const trimmedGenerated = generatedRoot.trim();
  const cloneDirty = trimmed !== config.cloneRoot;
  const generatedDirty = trimmedGenerated !== config.generatedRoot;
  const trimmedVault = vaultPath.trim();
  const vaultDirty = trimmedVault !== (config.vaultPath ?? "");
  const dirty = cloneDirty || generatedDirty || vaultDirty;
  const save = async () => {
    if (!trimmed || !trimmedGenerated) return;
    await setConfig.mutateAsync({
      body: {
        ...(cloneDirty ? { cloneRoot: trimmed } : {}),
        ...(generatedDirty ? { generatedRoot: trimmedGenerated } : {}),
        // Empty = unset: null makes the store drop the key (default vault).
        ...(vaultDirty ? { vaultPath: trimmedVault || null } : {}),
      },
    });
  };
  const discard = () => {
    setCloneRoot(config.cloneRoot);
    setGeneratedRoot(config.generatedRoot);
    setVaultPath(config.vaultPath ?? "");
  };
  useDraftPanel({ id: "machine", label: t("machine.title"), dirty, save, discard });

  return (
    <SettingsPanel
      actions={
        <PanelActions
          dirty={dirty}
          disabled={readOnly || trimmed.length === 0 || trimmedGenerated.length === 0}
          onDiscard={discard}
          onSave={() => void save().catch(() => undefined)}
          saving={setConfig.isPending}
        />
      }
      description={t("machine.panelHint")}
      id="machine"
      title={t("machine.title")}
      tone={dirty ? "dirty" : "default"}
    >
      <KeepAwakeRow />
      <SettingsRow
        changed={cloneDirty}
        hint={t("machine.cloneRootHint")}
        label={t("machine.cloneRootLabel")}
        was={cloneDirty ? config.cloneRoot : undefined}
      >
        <TextInputField
          hideLabel
          data-testid={MachineSectionTestId.CloneRoot}
          disabled={readOnly}
          label={t("machine.cloneRootLabel")}
          onChange={(e) => setCloneRoot(e.target.value)}
          placeholder={config.cloneRoot}
          value={cloneRoot}
        />
      </SettingsRow>
      <SettingsRow
        changed={generatedDirty}
        hint={
          generatedDirty
            ? t("machine.generatedRootWarning", { old: config.generatedRoot })
            : t("machine.generatedRootHint")
        }
        label={t("machine.generatedRootLabel")}
        was={generatedDirty ? config.generatedRoot : undefined}
      >
        <TextInputField
          hideLabel
          data-testid={MachineSectionTestId.GeneratedRoot}
          disabled={readOnly}
          label={t("machine.generatedRootLabel")}
          onChange={(e) => setGeneratedRoot(e.target.value)}
          placeholder={config.generatedRoot}
          value={generatedRoot}
        />
      </SettingsRow>
      <SettingsRow
        changed={vaultDirty}
        hint={t("machine.vaultPathHint")}
        label={t("machine.vaultPathLabel")}
        was={vaultDirty ? (config.vaultPath ?? "") : undefined}
      >
        <TextInputField
          hideLabel
          data-testid={MachineSectionTestId.VaultPath}
          disabled={readOnly}
          label={t("machine.vaultPathLabel")}
          onChange={(e) => setVaultPath(e.target.value)}
          placeholder="~/Documents/AI/Vault"
          value={vaultPath}
        />
      </SettingsRow>
    </SettingsPanel>
  );
}
