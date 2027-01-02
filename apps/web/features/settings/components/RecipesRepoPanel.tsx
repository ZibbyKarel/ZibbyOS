"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
  Chip,
  SettingsNote,
  SettingsPanel,
  SettingsRow,
  TextInputField,
} from "@zibby/design-system";
import { type MachineConfig, type RecipesStatus, isValidRecipesRemote } from "@zibby/contracts";
import { useMachineConfigQuery, useUpdateMachineConfigMutation } from "../../machine";
import { RecipesSyncButton } from "../../system/components/RecipesSyncButton";
import { RECIPES_STATE_TONE } from "../../system/components/RecipesStatusChip";
import {
  getRecipesStatusQueryKey,
  useRecipesStatusQuery,
} from "../../system/queries/useRecipesStatusQuery";
import { DirectoryPickerField } from "../../web/components/DirectoryPickerField";
import { useDraftPanel, useSettingsReadOnly } from "../draft/SettingsDraftProvider";
import { PanelActions } from "./PanelActions";

export enum RecipesRepoPanelTestId {
  Path = "recipes-repo-path",
  Remote = "recipes-repo-remote",
  State = "recipes-repo-state",
  Problems = "recipes-repo-problems",
}

/** Settings → Runtime: where the recipes repository lives, its remote and how it stands. */
export function RecipesRepoPanel() {
  const { data: config } = useMachineConfigQuery();
  const { data: status } = useRecipesStatusQuery();
  if (!config) return null;
  // Remount when the persisted values change so local state reseeds.
  return (
    <RecipesRepoEditor
      config={config}
      key={`${config.recipesPath ?? ""}|${config.recipesRemote ?? ""}`}
      status={status}
    />
  );
}

function RecipesRepoEditor({
  config,
  status,
}: {
  config: MachineConfig;
  status: RecipesStatus | undefined;
}) {
  const t = useTranslations("recipesSync");
  const tp = useTranslations("recipesSync.panel");
  const readOnly = useSettingsReadOnly();
  const queryClient = useQueryClient();
  const setConfig = useUpdateMachineConfigMutation();
  const [path, setPath] = useState(config.recipesPath ?? "");
  const [remote, setRemote] = useState(config.recipesRemote ?? "");

  const trimmedPath = path.trim();
  const trimmedRemote = remote.trim();
  const pathDirty = trimmedPath !== (config.recipesPath ?? "");
  const remoteDirty = trimmedRemote !== (config.recipesRemote ?? "");
  const remoteInvalid = trimmedRemote !== "" && !isValidRecipesRemote(trimmedRemote);
  const dirty = pathDirty || remoteDirty;

  const save = async () => {
    if (remoteInvalid) return;
    await setConfig.mutateAsync({
      body: {
        // Empty = unset: null drops the key (default location / current origin).
        ...(pathDirty ? { recipesPath: trimmedPath || null } : {}),
        ...(remoteDirty ? { recipesRemote: trimmedRemote || null } : {}),
      },
    });
    await queryClient.invalidateQueries({ queryKey: getRecipesStatusQueryKey() });
  };
  const discard = () => {
    setPath(config.recipesPath ?? "");
    setRemote(config.recipesRemote ?? "");
  };
  useDraftPanel({ id: "recipes", label: tp("title"), dirty, save, discard });

  const problems = status?.problems.length ? status.problems : status?.error ? [status.error] : [];

  return (
    <SettingsPanel
      actions={
        <>
          <PanelActions
            dirty={dirty}
            disabled={readOnly || remoteInvalid}
            onDiscard={discard}
            onSave={() => void save().catch(() => undefined)}
            saving={setConfig.isPending}
          />
          <RecipesSyncButton />
        </>
      }
      description={tp("hint")}
      id="recipes"
      title={tp("title")}
      tone={dirty ? "dirty" : "default"}
    >
      <SettingsRow
        changed={pathDirty}
        hint={pathDirty ? tp("pathRestart") : tp("pathHint")}
        label={tp("pathLabel")}
        was={pathDirty ? (config.recipesPath ?? "") : undefined}
      >
        <DirectoryPickerField
          hideLabel
          data-testid={RecipesRepoPanelTestId.Path}
          disabled={readOnly}
          label={tp("pathLabel")}
          onChange={setPath}
          placeholder={status?.path ?? "~/Documents/AI/ZibbyOS/recipes"}
          value={path}
        />
      </SettingsRow>
      <SettingsRow
        changed={remoteDirty}
        hint={remoteInvalid ? tp("remoteInvalid") : tp("remoteHint")}
        label={tp("remoteLabel")}
        was={remoteDirty ? (config.recipesRemote ?? "") : undefined}
      >
        <TextInputField
          hideLabel
          data-testid={RecipesRepoPanelTestId.Remote}
          disabled={readOnly}
          label={tp("remoteLabel")}
          onChange={(e) => setRemote(e.target.value)}
          placeholder={status?.remote ?? "git@github.com:owner/recipes.git"}
          value={remote}
        />
      </SettingsRow>
      {status ? (
        <SettingsRow
          hint={t("counts", {
            uncommitted: status.uncommitted,
            unpushed: status.unpushed,
            behind: status.behind,
          })}
          label={tp("stateLabel")}
        >
          <Chip
            dot
            data-testid={RecipesRepoPanelTestId.State}
            tone={RECIPES_STATE_TONE[status.state]}
          >
            {t(`state.${status.state}`)}
          </Chip>
        </SettingsRow>
      ) : null}
      {status?.restartRequired ? (
        <SettingsNote tone="wait">{tp("restartNeeded")}</SettingsNote>
      ) : null}
      {problems.length ? (
        <SettingsNote tone="wait">
          <span data-testid={RecipesRepoPanelTestId.Problems}>{problems.join(" · ")}</span>
        </SettingsNote>
      ) : null}
    </SettingsPanel>
  );
}
