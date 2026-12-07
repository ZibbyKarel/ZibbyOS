"use client";

import {
  AUTOMATION_KEYS,
  AUTONOMY_ACTIONS,
  AUTONOMY_ACTION_GROUPS,
  AUTONOMY_ACTION_IDS,
  type AutomationKey,
  type AutomationLevel,
  type AutonomyActionId,
  type AutonomyActions,
  type AutopilotAutomation,
} from "@zibby/contracts";
import {
  Button,
  Container,
  Row,
  SegmentedControl,
  Stack,
  Tag,
  TextInputField,
  Toggle,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  type Effective,
  type GovNode,
  effectiveAction,
  effectiveCapability,
  ownAction,
  ownCapability,
  setAction,
  setCapability,
} from "../governance";

export enum NodeSettingsTestId {
  Root = "node-settings",
  /** Each group, with `data-group` = its id. */
  Group = "node-settings-group",
  /** Suffixed with the action id or capability key. */
  Row = "node-settings-row",
  /** Suffixed with the action id or capability key: the inherited source. */
  Source = "node-settings-source",
  /** Suffixed with the action id: the locked ceiling in place of the options. */
  Ceiling = "node-settings-ceiling",
  OnlyOverridden = "node-settings-only-overridden",
  /** Under „Práce“: the mode caps it, and a team-owned PR follows its team. */
  WorkHint = "node-settings-work-hint",
  Branches = "node-settings-branches",
  BranchAdd = "node-settings-branch-add",
  /** Suffixed with the branch name. */
  BranchRow = "node-settings-branch-row",
}

export interface NodeSettingsProps {
  node: GovNode;
  /** The path root › … › node (`chainOf`). */
  chain: GovNode[];
  actions: AutonomyActions;
  automation: AutopilotAutomation;
  onActions: (next: AutonomyActions, message: string) => void;
  onAutomation: (next: AutopilotAutomation, message: string) => void;
}

const LEVELS: readonly AutomationLevel[] = ["manual", "semi", "auto"];
const INHERIT = "inherit";

/**
 * The selected node's settings: the 19 actions in their groups plus, below the root, the six
 * capabilities („Práce“). Each row is Dědit / Ručně / Poloautomat / Automat (the root has no
 * Dědit); an inherited row names where its value comes from. Push branches live on the root.
 */
export function NodeSettings({
  node,
  chain,
  actions,
  automation,
  onActions,
  onAutomation,
}: NodeSettingsProps) {
  const t = useTranslations("autopilot");
  const tl = useTranslations("autonomyLevel");
  const [only, setOnly] = useState(false);
  const [branch, setBranch] = useState("");
  const isRoot = node.kind === "root";
  const labelOf = (n: GovNode) => (n.kind === "root" ? t("gov.root") : n.label);
  // `from` is a chain node, the project's out-of-tree team, or `builtin`/`root` (= Výchozí).
  const sourceName = (from: string) =>
    labelOf(
      (from === node.team?.id ? node.team : chain.find((n) => n.id === from)) ?? chain[0] ?? node,
    );
  const message = (what: string, level: AutomationLevel | undefined) =>
    `${what} · ${labelOf(node)} → ${level ? tl(level) : t("gov.inherit")}`;

  const row = (
    id: string,
    label: string,
    own: AutomationLevel | undefined,
    eff: Effective,
    onPick: (level: AutomationLevel | undefined) => void,
    opts: { ceiling?: boolean; hint?: string; extra?: React.ReactNode } = {},
  ) => (
    <Stack data-testid={`${NodeSettingsTestId.Row}-${id}`} gap="50" key={id}>
      <Row wrap align="center" gap="200" justify="between">
        <Stack gap="0">
          <Typography type="label">{label}</Typography>
          {opts.hint ? (
            <Typography size="sm" type="text" variant="secondary">
              {opts.hint}
            </Typography>
          ) : null}
          {!own && !isRoot && !opts.ceiling ? (
            <Typography
              data-testid={`${NodeSettingsTestId.Source}-${id}`}
              size="sm"
              type="text"
              variant="secondary"
            >
              {`${t("gov.from", { source: sourceName(eff.from) })} · ${tl(eff.level)}`}
            </Typography>
          ) : null}
        </Stack>
        {opts.ceiling ? (
          <Stack align="end" gap="0">
            <Tag data-testid={`${NodeSettingsTestId.Ceiling}-${id}`} icon="lock">
              {/* A stored value below the cap (e.g. `manual`) is what the engine applies. */}
              {eff.level === "semi" ? t("gov.ceiling") : tl(eff.level)}
            </Tag>
            <Typography size="sm" type="text" variant="secondary">
              {t("gov.ceilingHint")}
            </Typography>
          </Stack>
        ) : (
          <SegmentedControl
            ariaLabel={label}
            items={[
              ...(isRoot ? [] : [{ value: INHERIT, label: t("gov.inherit") }]),
              ...LEVELS.map((l) => ({ value: l, label: tl(l) })),
            ]}
            onChange={(v) => onPick(v === INHERIT ? undefined : (v as AutomationLevel))}
            size="sm"
            value={own ?? (isRoot ? eff.level : INHERIT)}
          />
        )}
      </Row>
      {opts.extra}
    </Stack>
  );

  const setBranches = (next: Record<string, AutomationLevel>) =>
    onActions({ ...actions, pushBranches: next }, t("gov.saved"));
  const branchName = branch.trim();
  // A git branch name never contains whitespace.
  const branchValid = branchName !== "" && !/\s/.test(branchName);
  const branches = isRoot ? (
    <Stack data-testid={NodeSettingsTestId.Branches} gap="50">
      <Typography type="label">{t("gov.branches")}</Typography>
      <Typography size="sm" type="text" variant="secondary">
        {t("gov.branchHint")}
      </Typography>
      {Object.entries(actions.pushBranches).map(([name, level]) => (
        <Row
          align="center"
          data-testid={`${NodeSettingsTestId.BranchRow}-${name}`}
          gap="100"
          key={name}
        >
          <Tag>{name}</Tag>
          <SegmentedControl
            ariaLabel={name}
            items={LEVELS.map((l) => ({ value: l, label: tl(l) }))}
            onChange={(v) => setBranches({ ...actions.pushBranches, [name]: v as AutomationLevel })}
            size="sm"
            value={level}
          />
          <Button
            intent="ghost"
            onClick={() => {
              const rest = { ...actions.pushBranches };
              delete rest[name];
              setBranches(rest);
            }}
            size="sm"
          >
            {t("gov.branchRemove")}
          </Button>
        </Row>
      ))}
      <Row align="end" gap="100">
        <Container width="220px">
          <TextInputField
            hideLabel
            label={t("gov.branchName")}
            onChange={(e) => setBranch(e.target.value)}
            placeholder={t("gov.branchName")}
            value={branch}
          />
        </Container>
        <Button
          data-testid={NodeSettingsTestId.BranchAdd}
          disabled={!branchValid || branchName in actions.pushBranches}
          onClick={() => {
            setBranches({ ...actions.pushBranches, [branchName]: "semi" });
            setBranch("");
          }}
          size="sm"
        >
          {t("gov.branchAdd")}
        </Button>
      </Row>
    </Stack>
  ) : null;

  const actionRow = (id: AutonomyActionId) => {
    const own = ownAction(actions, node, id);
    if (only && !own && !(id === "push" && isRoot && Object.keys(actions.pushBranches).length))
      return null;
    return row(
      id,
      t(`gov.action_${id}`),
      own,
      effectiveAction(actions, chain, id),
      (level) =>
        onActions(setAction(actions, node, id, level), message(t(`gov.action_${id}`), level)),
      {
        ceiling: AUTONOMY_ACTIONS[id].ceiling !== undefined,
        ...(id === "payment" ? { hint: t("gov.actionHint_payment") } : {}),
        ...(id === "push" ? { extra: branches } : {}),
      },
    );
  };
  const capabilityRow = (key: AutomationKey) => {
    const own = ownCapability(automation, node, key);
    if (only && !own) return null;
    return row(key, t(key), own, effectiveCapability(automation, chain, key), (level) =>
      onAutomation(setCapability(automation, node, key, level), message(t(key), level)),
    );
  };

  const groups = [
    ...AUTONOMY_ACTION_GROUPS.map((g) => ({
      id: g as (typeof AUTONOMY_ACTION_GROUPS)[number] | "work",
      rows: AUTONOMY_ACTION_IDS.filter((id) => AUTONOMY_ACTIONS[id].group === g).map(actionRow),
    })),
    ...(isRoot ? [] : [{ id: "work" as const, rows: AUTOMATION_KEYS.map(capabilityRow) }]),
  ]
    .map((g) => ({ ...g, rows: g.rows.filter((r) => r !== null) }))
    .filter((g) => g.rows.length);

  return (
    <Stack data-testid={NodeSettingsTestId.Root} gap="200">
      <Row align="center" data-testid={NodeSettingsTestId.OnlyOverridden} gap="100">
        <Toggle checked={only} label={t("gov.onlyOverridden")} onChange={setOnly} size="sm" />
        <Typography size="sm" type="text">
          {t("gov.onlyOverridden")}
        </Typography>
      </Row>
      {groups.length ? (
        groups.map((g) => (
          <Stack data-group={g.id} data-testid={NodeSettingsTestId.Group} gap="100" key={g.id}>
            <Typography type="subtitle">{t(`gov.group_${g.id}`)}</Typography>
            {g.id === "work" ? (
              <Typography
                data-testid={NodeSettingsTestId.WorkHint}
                size="sm"
                type="text"
                variant="secondary"
              >
                {`${t("gov.workModeHint")} ${t("gov.workPrHint")}`}
              </Typography>
            ) : null}
            {g.rows}
          </Stack>
        ))
      ) : (
        <Typography type="text" variant="secondary">
          {t("gov.noOverrides")}
        </Typography>
      )}
    </Stack>
  );
}
