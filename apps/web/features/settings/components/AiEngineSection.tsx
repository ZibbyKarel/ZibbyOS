"use client";

import { useTranslations } from "next-intl";
import {
  Container,
  SettingsNote,
  SettingsOptionCard,
  SettingsOptionGroup,
  SettingsPanel,
  SettingsRow,
  Stack,
  StatusBadge,
  Typography,
} from "@zibby/design-system";
import {
  type AiEngineStatus,
  MODEL_FAMILIES,
  MODEL_FAMILY_PROVIDER,
  MODEL_TIERS,
  type ModelFamily,
  type ModelTier,
  type SystemConfig,
  resolveTierModel,
} from "@zibby/contracts";
import {
  AiEngineModelPicker,
  OperatorTokenNotice,
  modelFamilyChoice,
  useAiEnginesQuery,
} from "../../ai-providers";
import { catalogIds } from "../../../utils/engine";
import { isOperatorTokenError } from "../../../state/operatorToken";
import {
  useAiEngineSwitchQuery,
  useSetSystemConfigMutation,
  useSwitchAiEngineMutation,
  useSystemConfigQuery,
} from "../../system";

/** Testids for the AI engine card. */
export enum AiEngineSectionTestId {
  Family = "ai-engine-family",
  /** Wraps the note shown while an engine switch waits for active runs to finish. */
  PendingSwitch = "ai-engine-pending-switch",
  OpencodeStatus = "ai-engine-opencode-status",
  /** Suffixed with the family, e.g. `ai-engine-family-hint-openai`. */
  FamilyHint = "ai-engine-family-hint",
  Unchecked = "ai-engine-unchecked",
  Providers = "ai-engine-providers",
  NoProviders = "ai-engine-no-providers",
  Blocked = "ai-engine-blocked",
  Levels = "ai-engine-levels",
  /** Suffixed with the tier, e.g. `ai-engine-level-haiku`. */
  Level = "ai-engine-level",
  /** Suffixed with the tier; shown on a level that does not run its own mapped model. */
  LevelFallback = "ai-engine-level-fallback",
}

/** Glyph tile text per engine / family. */
const GLYPH: Record<string, string> = {
  claude: "Cl",
  opencode: "oc",
  openai: "Oa",
  bluecode: "bc",
};

/**
 * The operator switches the engine at runtime (queued while runs are active) and picks a model
 * family (Claude / OpenAI / OpenCode free), which presets the level models and the default
 * model; the pickers below stay for manual overrides. Persisted on the file-backed SystemConfig with a spread-PUT.
 * Credentials are never entered here: connecting a provider is `opencode auth login` in a terminal.
 */
export function AiEngineSection() {
  const { data: config } = useSystemConfigQuery();
  const { data: engines } = useAiEnginesQuery();
  if (!config) return null;
  return <AiEngineEditor config={config} engines={engines?.engines} />;
}

interface AiEngineEditorProps {
  config: SystemConfig;
  engines: AiEngineStatus[] | undefined;
}

function AiEngineEditor({ config, engines }: AiEngineEditorProps) {
  const t = useTranslations("aiEngine");
  const setConfig = useSetSystemConfigMutation();
  const switchEngine = useSwitchAiEngineMutation();
  const { data: switchStatus } = useAiEngineSwitchQuery();
  const pending = switchStatus?.pending ?? null;
  const opencode = engines?.find((e) => e.id === "opencode");
  const models = opencode?.models ?? [];
  const model = config.opencodeModel;
  const listed = catalogIds(engines);

  const { catalogReadable, disconnected, choose } = modelFamilyChoice(
    config,
    engines,
    setConfig.mutate,
    () => switchEngine.mutate({ body: { engine: "opencode" } }),
  );
  const chooseModel = (id: string) => setConfig.mutate({ body: { ...config, opencodeModel: id } });

  const chooseTierModel = (tier: ModelTier, id: string) => {
    const rest = Object.fromEntries(
      Object.entries(config.opencodeTierModels).filter(([k]) => k !== tier),
    );
    setConfig.mutate({
      body: { ...config, opencodeTierModels: id ? { ...rest, [tier]: id } : rest },
    });
  };

  const ts = useTranslations("settings.engines");
  const count = (f: ModelFamily) =>
    models.filter((m) => m.id.startsWith(`${MODEL_FAMILY_PROVIDER[f]}/`)).length;

  return (
    <>
      <SettingsPanel description={ts("activeHint")} id="engine" title={ts("active")}>
        <SettingsOptionGroup ariaLabel={ts("active")}>
          {(["claude", "opencode"] as const).map((id) => {
            const status = engines?.find((e) => e.id === id);
            return (
              <SettingsOptionCard
                checked={id === config.aiEngine}
                disabled={engines !== undefined && status?.available === false}
                key={id}
                label={t(`engine.${id}`)}
                media={GLYPH[id]}
                meta={
                  <>
                    <span>
                      <StatusBadge tone={status?.available ? "ok" : "off"}>
                        {status?.available ? ts("installed") : ts("notInstalled")}
                      </StatusBadge>{" "}
                      {status?.version && (
                        <Typography mono as="span" size="sm" type="note">
                          {`v${/\d+(\.\d+)+/.exec(status.version)?.[0] ?? status.version}`}
                        </Typography>
                      )}
                    </span>
                    {id === "opencode" && (
                      <Typography
                        as="span"
                        data-testid={AiEngineSectionTestId.OpencodeStatus}
                        size="xs"
                        type="note"
                        variant="tertiary"
                      >
                        {!opencode
                          ? t("runsOn")
                          : opencode.available
                            ? t("runsOnAvailable", { version: opencode.version ?? "?" })
                            : t("runsOnMissing")}
                      </Typography>
                    )}
                  </>
                }
                onSelect={() => {
                  // Clicking the current engine while a switch is pending cancels it.
                  if (id !== config.aiEngine || pending)
                    switchEngine.mutate({ body: { engine: id } });
                }}
              />
            );
          })}
        </SettingsOptionGroup>
        {pending && (
          <div data-testid={AiEngineSectionTestId.PendingSwitch}>
            <SettingsNote tone="wait">
              {ts("pendingSwitch", {
                engine: t(`engine.${pending}`),
                n: switchStatus?.activeRuns ?? 0,
              })}
            </SettingsNote>
          </div>
        )}
        {opencode && !opencode.available && (
          <div data-testid={AiEngineSectionTestId.Blocked}>
            <SettingsNote tone="wait">{t("blockedUnavailable")}</SettingsNote>
          </div>
        )}
      </SettingsPanel>

      <SettingsPanel description={ts("familiesHint")} id="families" title={t("familyTitle")}>
        <span data-testid={AiEngineSectionTestId.Family}>
          <SettingsOptionGroup ariaLabel={t("familyTitle")}>
            {MODEL_FAMILIES.map((f) => {
              const off = disconnected.includes(f);
              return (
                <SettingsOptionCard
                  badge={
                    catalogReadable && (
                      <StatusBadge tone={off ? "off" : "ok"}>
                        {off ? ts("notConnected") : ts("connected")}
                      </StatusBadge>
                    )
                  }
                  checked={config.modelFamily === f}
                  disabled={off}
                  hint={catalogReadable ? ts("modelCount", { n: count(f) }) : undefined}
                  key={f}
                  label={t(`family.${f}`)}
                  media={GLYPH[f]}
                  onSelect={() => choose(f)}
                  radio={false}
                />
              );
            })}
          </SettingsOptionGroup>
        </span>
        {disconnected.map((f) => (
          <div data-testid={`${AiEngineSectionTestId.FamilyHint}-${f}`} key={f}>
            <SettingsNote tone="wait">
              {f === "bluecode"
                ? t("familyBlueCodeNotConnected", { family: t(`family.${f}`) })
                : t("familyNotConnected", {
                    family: t(`family.${f}`),
                    command: `opencode auth login ${MODEL_FAMILY_PROVIDER[f]}`,
                  })}
            </SettingsNote>
          </div>
        ))}
        {!catalogReadable && (
          <div data-testid={AiEngineSectionTestId.Unchecked}>
            <SettingsNote>{t("presetUnchecked")}</SettingsNote>
          </div>
        )}
      </SettingsPanel>

      {opencode?.available && (
        <SettingsPanel description={t("hint")} id="opencode-model" title={t("model")}>
          <SettingsRow stack label={ts("providersLabel")}>
            {opencode.providers && opencode.providers.length > 0 ? (
              <Typography data-testid={AiEngineSectionTestId.Providers} size="sm" type="text">
                {t("providers", { list: opencode.providers.join(", ") })}
              </Typography>
            ) : (
              <Typography
                data-testid={AiEngineSectionTestId.NoProviders}
                leading="snug"
                size="sm"
                type="note"
                variant="secondary"
              >
                {t("noProviders")}
              </Typography>
            )}
          </SettingsRow>
          <Container padding="250">
            <Stack gap="200">
              <AiEngineModelPicker
                label={t("defaultModel")}
                loaded={engines !== undefined}
                models={models}
                onChange={chooseModel}
                value={model}
              />
              <Typography mono leading="snug" size="2xs" type="note" variant="tertiary">
                {t("levelsHint")}
              </Typography>
              <Stack data-testid={AiEngineSectionTestId.Levels} gap="100">
                <Typography mono size="sm" type="note" variant="secondary">
                  {t("levelsTitle")}
                </Typography>
                {MODEL_TIERS.map((tier, i) => {
                  const runs = resolveTierModel(tier, config.opencodeTierModels, model, listed);
                  return (
                    <span data-testid={`${AiEngineSectionTestId.Level}-${tier}`} key={tier}>
                      <AiEngineModelPicker
                        clearable
                        quiet
                        label={t("levelRow", { n: i + 1, name: tier })}
                        loaded={engines !== undefined}
                        models={models}
                        onChange={(id) => chooseTierModel(tier, id)}
                        value={config.opencodeTierModels[tier] ?? ""}
                      />
                      {runs && runs !== config.opencodeTierModels[tier] && (
                        <Typography
                          mono
                          data-testid={`${AiEngineSectionTestId.LevelFallback}-${tier}`}
                          size="2xs"
                          type="note"
                          variant="tertiary"
                        >
                          {t("levelFallback", { model: runs })}
                        </Typography>
                      )}
                    </span>
                  );
                })}
              </Stack>
            </Stack>
          </Container>
        </SettingsPanel>
      )}
      {(setConfig.isError || switchEngine.isError) &&
        (isOperatorTokenError(setConfig.error) || isOperatorTokenError(switchEngine.error) ? (
          <OperatorTokenNotice />
        ) : (
          <Typography size="sm" tone="bad" type="text">
            {t("saveFailed")}
          </Typography>
        ))}
    </>
  );
}
