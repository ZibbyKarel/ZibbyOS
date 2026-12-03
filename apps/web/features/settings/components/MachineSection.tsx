"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  Checkbox,
  SettingsPanel,
  SettingsRow,
  Stack,
  TextInputField,
  Typography,
} from "@zibby/design-system";
import type { MachineConfig } from "@zibby/contracts";
import { useCompaniesQuery } from "../../companies";
import { useMachineConfigQuery, useUpdateMachineConfigMutation } from "../../machine";
import { useDraftPanel, useSettingsReadOnly } from "../draft/SettingsDraftProvider";
import { KeepAwakeRow } from "./KeepAwakeRow";
import { PanelActions } from "./PanelActions";

/** Testids for the per-machine config editor (the screen + tests select via these). */
export enum MachineSectionTestId {
  CloneRoot = "machine-clone-root",
  GeneratedRoot = "machine-generated-root",
  Company = "machine-company",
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
      key={`${config.cloneRoot}|${config.generatedRoot}|${(config.companies ?? []).join(",")}`}
    />
  );
}

function MachineEditor({ config }: { config: MachineConfig }) {
  const t = useTranslations("settings");
  const readOnly = useSettingsReadOnly();
  const setConfig = useUpdateMachineConfigMutation();
  const [cloneRoot, setCloneRoot] = useState(config.cloneRoot);
  const [generatedRoot, setGeneratedRoot] = useState(config.generatedRoot);
  const { data: companies = [] } = useCompaniesQuery();
  const [armed, setArmed] = useState<string[]>(config.companies ?? []);

  const trimmed = cloneRoot.trim();
  const trimmedGenerated = generatedRoot.trim();
  const cloneDirty = trimmed !== config.cloneRoot;
  const generatedDirty = trimmedGenerated !== config.generatedRoot;
  const companiesDirty =
    armed.slice().sort().join(",") !== (config.companies ?? []).slice().sort().join(",");
  const dirty = cloneDirty || generatedDirty || companiesDirty;
  const save = async () => {
    if (!trimmed || !trimmedGenerated) return;
    await setConfig.mutateAsync({
      body: {
        ...(cloneDirty ? { cloneRoot: trimmed } : {}),
        ...(generatedDirty ? { generatedRoot: trimmedGenerated } : {}),
        ...(companiesDirty ? { companies: armed } : {}),
      },
    });
  };
  const discard = () => {
    setCloneRoot(config.cloneRoot);
    setGeneratedRoot(config.generatedRoot);
    setArmed(config.companies ?? []);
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
      {companies.length > 0 && (
        <SettingsRow
          stack
          changed={companiesDirty}
          hint={t("machine.companiesHint")}
          label={t("machine.companiesLabel")}
        >
          <Stack gap="100">
            {companies.map((c) => (
              <Stack align="center" direction="row" gap="100" key={c.id}>
                <Checkbox
                  checked={armed.includes(c.id)}
                  data-testid={`${MachineSectionTestId.Company}-${c.id}`}
                  disabled={readOnly}
                  label={c.name}
                  onChange={(next) =>
                    setArmed((cur) => (next ? [...cur, c.id] : cur.filter((id) => id !== c.id)))
                  }
                  size="sm"
                />
                <Typography size="sm" type="text">
                  {c.name}
                </Typography>
              </Stack>
            ))}
          </Stack>
        </SettingsRow>
      )}
    </SettingsPanel>
  );
}
