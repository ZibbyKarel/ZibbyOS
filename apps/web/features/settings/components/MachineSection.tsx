"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { SettingsPanel, SettingsRow, TextInputField, Typography } from "@zibby/design-system";
import type { MachineConfig } from "@zibby/contracts";
import { getDesktopTarget } from "../../../state/desktopTarget";
import {
  useMachineConfigQuery,
  useMachineIdentityQuery,
  useUpdateMachineConfigMutation,
} from "../../machine";
import { useDraftPanel, useSettingsReadOnly } from "../draft/SettingsDraftProvider";
import { KeepAwakeRow } from "./KeepAwakeRow";
import { PanelActions } from "./PanelActions";
import { DirectoryPickerField } from "../../web/components/DirectoryPickerField";

/** Testids for the per-machine config editor (the screen + tests select via these). */
export enum MachineSectionTestId {
  CloneRoot = "machine-clone-root",
  GeneratedRoot = "machine-generated-root",
  VaultPath = "machine-vault-path",
  Name = "machine-name",
  RemoteNote = "machine-remote-note",
}

/**
 * THIS machine's per-machine config — `cloneRoot` (where ZIBBY clones a
 * project when it is not already present), the computer's `name` (todo-38) and `generatedRoot` (where run deliverables land). Per-machine and never synced; keep-awake
 * is a per-browser switch that applies instantly (no draft).
 */
export function MachineSection() {
  const { data: config } = useMachineConfigQuery();
  if (!config) return null;
  // Remount the editor when the persisted config changes so local state reseeds.
  return (
    <MachineEditor
      config={config}
      key={`${config.cloneRoot}|${config.generatedRoot}|${config.vaultPath ?? ""}|${config.name ?? ""}`}
    />
  );
}

function MachineEditor({ config }: { config: MachineConfig }) {
  const t = useTranslations("settings");
  const tRemote = useTranslations("remote");
  const readOnly = useSettingsReadOnly();
  // Remote mode: the paths below belong to the other computer (todo-40).
  const remoteTarget = getDesktopTarget()?.mode === "remote";
  const { data: identity } = useMachineIdentityQuery();
  const remoteName = identity?.name ?? identity?.hostname ?? getDesktopTarget()?.name ?? "";
  const setConfig = useUpdateMachineConfigMutation();
  const [cloneRoot, setCloneRoot] = useState(config.cloneRoot);
  const [generatedRoot, setGeneratedRoot] = useState(config.generatedRoot);

  const [vaultPath, setVaultPath] = useState(config.vaultPath ?? "");
  const [name, setName] = useState(config.name ?? "");

  const trimmed = cloneRoot.trim();
  const trimmedGenerated = generatedRoot.trim();
  const cloneDirty = trimmed !== config.cloneRoot;
  const generatedDirty = trimmedGenerated !== config.generatedRoot;
  const trimmedVault = vaultPath.trim();
  const vaultDirty = trimmedVault !== (config.vaultPath ?? "");
  const trimmedName = name.trim();
  const nameDirty = trimmedName !== (config.name ?? "");
  // A name can be changed but never cleared (todo-38).
  const nameInvalid = !trimmedName && config.name !== undefined;
  const dirty = cloneDirty || generatedDirty || vaultDirty || nameDirty;
  const save = async () => {
    if (!trimmed || !trimmedGenerated || nameInvalid) return;
    await setConfig.mutateAsync({
      body: {
        ...(cloneDirty ? { cloneRoot: trimmed } : {}),
        ...(generatedDirty ? { generatedRoot: trimmedGenerated } : {}),
        // Empty = unset: null makes the store drop the key (default vault).
        ...(vaultDirty ? { vaultPath: trimmedVault || null } : {}),
        ...(nameDirty && trimmedName ? { name: trimmedName } : {}),
      },
    });
  };
  const discard = () => {
    setCloneRoot(config.cloneRoot);
    setGeneratedRoot(config.generatedRoot);
    setVaultPath(config.vaultPath ?? "");
    setName(config.name ?? "");
  };
  useDraftPanel({ id: "machine", label: t("machine.title"), dirty, save, discard });

  return (
    <SettingsPanel
      actions={
        <PanelActions
          dirty={dirty}
          disabled={
            readOnly || trimmed.length === 0 || trimmedGenerated.length === 0 || nameInvalid
          }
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
      {remoteTarget ? (
        <Typography
          data-testid={MachineSectionTestId.RemoteNote}
          size="xs"
          type="note"
          variant="tertiary"
        >
          {tRemote("machinePaths", { name: remoteName })}
        </Typography>
      ) : null}
      <KeepAwakeRow />
      <SettingsRow
        changed={nameDirty}
        hint={t("machine.nameHint", { id: config.instanceId ?? "—" })}
        label={t("machine.nameLabel")}
        was={nameDirty ? (config.name ?? "") : undefined}
      >
        <TextInputField
          hideLabel
          data-testid={MachineSectionTestId.Name}
          disabled={readOnly}
          label={t("machine.nameLabel")}
          maxLength={64}
          onChange={(e) => setName(e.target.value)}
          value={name}
        />
      </SettingsRow>
      <SettingsRow
        changed={cloneDirty}
        hint={t("machine.cloneRootHint")}
        label={t("machine.cloneRootLabel")}
        was={cloneDirty ? config.cloneRoot : undefined}
      >
        <DirectoryPickerField
          hideLabel
          data-testid={MachineSectionTestId.CloneRoot}
          disabled={readOnly}
          label={t("machine.cloneRootLabel")}
          onChange={setCloneRoot}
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
        <DirectoryPickerField
          hideLabel
          data-testid={MachineSectionTestId.GeneratedRoot}
          disabled={readOnly}
          label={t("machine.generatedRootLabel")}
          onChange={setGeneratedRoot}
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
        <DirectoryPickerField
          hideLabel
          data-testid={MachineSectionTestId.VaultPath}
          disabled={readOnly}
          label={t("machine.vaultPathLabel")}
          onChange={setVaultPath}
          placeholder="~/Documents/AI/Vault"
          value={vaultPath}
        />
      </SettingsRow>
    </SettingsPanel>
  );
}
