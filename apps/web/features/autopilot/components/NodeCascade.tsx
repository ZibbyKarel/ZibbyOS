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
  type CascadeCell,
  type CascadeColumn,
  type CascadeGroup,
  CascadeMatrix,
  type CascadeRow,
  Container,
  DashedBanner,
  Row,
  SegmentedControl,
  Stack,
  Tag,
  TextInputField,
  Tooltip,
  Typography,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  type GovNode,
  effectiveAction,
  effectiveCapability,
  lower,
  overrideCount,
  ownAction,
  ownCapability,
  setAction,
  setCapability,
} from "../governance";

export enum NodeCascadeTestId {
  Root = "node-cascade",
  OwnCount = "node-cascade-own-count",
  OnlyOwn = "node-cascade-only-own",
  ResetAll = "node-cascade-reset-all",
  Empty = "node-cascade-empty",
  BranchAdd = "node-cascade-branch-add",
  /** Suffixed with the branch name. */
  BranchRemove = "node-cascade-branch-remove",
}

export interface NodeCascadeProps {
  /** The path root › … › selected node (`chainOf`). */
  chain: GovNode[];
  actions: AutonomyActions;
  automation: AutopilotAutomation;
  /** How many own settings all nodes below the root have together (root summary). */
  belowCount: number;
  onActions: (next: AutonomyActions, message: string) => void;
  onAutomation: (next: AutopilotAutomation, message: string) => void;
  /** Clear every own action and capability of the selected node in one save. */
  onResetAll: (node: GovNode) => void;
  onSelect: (nodeId: string) => void;
}

interface RowSpec {
  key: string;
  label: string;
  ceiling: boolean;
  /** Tooltip next to the label (a gate behaviour the table does not configure). */
  hint?: string;
  own: (n: GovNode) => AutomationLevel | undefined;
  result: AutomationLevel;
  /** What the Všude column shows: the built-in or default for an action, a fixed manual for work. */
  rootValue: AutomationLevel;
  start: AutomationLevel;
  /** Columns that take no part (the root for a capability). */
  skip: (n: GovNode) => boolean;
  pick: (n: GovNode, level: AutomationLevel | undefined, message: string) => void;
}

/**
 * The selected node as a cascade: one column per node on its chain (Všude → company → team →
 * project) plus the result, one row per action and, below the root, per capability. A cell edits
 * the column's own node; the line through the cells shows which value flows on. The root also
 * lists the push branches.
 */
export function NodeCascade({
  chain,
  actions,
  automation,
  belowCount,
  onActions,
  onAutomation,
  onResetAll,
  onSelect,
}: NodeCascadeProps) {
  const t = useTranslations("autopilot");
  const tl = useTranslations("autonomyLevel");
  const [only, setOnly] = useState(false);
  const [branch, setBranch] = useState("");
  const node = chain.at(-1);
  if (!node) return null;
  const isRoot = node.kind === "root";
  const nameOf = (n: GovNode) => (n.kind === "root" ? t("gov.root") : n.label);
  const own = overrideCount(node, actions, automation);

  const chatNote = t("gov.chatAlwaysAsks");
  const ownerNote = t("gov.ownershipNote");
  // Defaults' push-branch rules tighten the push on every level, but are only listed on the root.
  const branchRules = Object.entries(actions.pushBranches)
    .map(([name, level]) => `${name}: ${tl(level)}`)
    .join(", ");
  const hintOf = (id: AutonomyActionId): { hint?: string } => {
    if (id === "delete" || id === "overwrite" || id === "move")
      return { hint: `${ownerNote} ${chatNote}` };
    if (id === "mcpRead" || id === "mcpWrite" || id === "opaqueShell") return { hint: chatNote };
    if (id === "push" && !isRoot && branchRules)
      return { hint: t("gov.branchInherited", { rules: branchRules }) };
    return {};
  };

  const actionSpec = (id: AutonomyActionId): RowSpec => ({
    key: id,
    label: t(`gov.action_${id}`),
    ceiling: AUTONOMY_ACTIONS[id].ceiling !== undefined,
    ...hintOf(id),
    own: (n) => ownAction(actions, n, id),
    result: effectiveAction(actions, chain, id).level,
    rootValue: actions.defaults[id] ?? AUTONOMY_ACTIONS[id].default,
    start: AUTONOMY_ACTIONS[id].default,
    skip: () => false,
    pick: (n, level, message) => onActions(setAction(actions, n, id, level), message),
  });
  const capabilitySpec = (key: AutomationKey): RowSpec => ({
    key,
    label: t(key),
    ceiling: false,
    own: (n) => ownCapability(automation, n, key),
    // The stored cell, not capped by ZIBBY's mode (the top bar shows the mode).
    result: effectiveCapability(automation, chain, key).level,
    rootValue: "manual",
    start: "manual",
    skip: (n) => n.kind === "root",
    pick: (n, level, message) => onAutomation(setCapability(automation, n, key, level), message),
  });

  const columns: CascadeColumn[] = chain.map((n, i) => {
    const children = n.children ?? [];
    const first = children[0];
    return {
      key: n.id,
      type: n.kind === "root" ? t("gov.root") : t(`gov.kind_${n.kind}`),
      name: n.kind === "root" ? t("gov.kind_root") : n.label,
      ...(i === chain.length - 1
        ? { current: true }
        : { onSelect: () => onSelect(n.id), selectAriaLabel: nameOf(n) }),
      ...(first
        ? {
            picker: {
              title: t("gov.pick", { type: t(`gov.kind_${first.kind}`) }),
              ariaLabel: t("gov.pickAria", { name: nameOf(n) }),
              items: children.map((c) => {
                const count = overrideCount(c, actions, automation);
                return {
                  key: c.id,
                  label: c.label,
                  ...(count ? { meta: t("gov.ownMeta", { count }) } : {}),
                  current: c.id === chain[i + 1]?.id,
                  onSelect: () => onSelect(c.id),
                };
              }),
            },
          }
        : {}),
    };
  });

  const toRow = (spec: RowSpec) => {
    // A ceiling caps what is shown too: a stored `auto` is inert and must not look effective.
    const cap = (v: AutomationLevel | undefined) => (v && spec.ceiling ? lower(v, "semi") : v);
    const own_ = chain.map((n) => (spec.skip(n) ? undefined : cap(spec.own(n))));
    // carry[i] = the level leaving column i; sourceName[i] = who set it ("Všude" when nobody did).
    const carry: AutomationLevel[] = [];
    const source: string[] = [];
    own_.forEach((v, i) => {
      carry[i] = v ?? carry[i - 1] ?? spec.start;
      source[i] = v ? nameOf(chain[i] as GovNode) : (source[i - 1] ?? t("gov.root"));
    });
    const cells: CascadeCell[] = chain.map((n, i) => {
      // The root has no result column, so its one column shows what applies (own or built-in).
      // Otherwise the Všude column always shows its chip: the default, struck once a later column sets one.
      const value = isRoot ? spec.result : i === 0 ? cap(spec.rootValue) : own_[i];
      const current = i === chain.length - 1;
      const editable = !spec.ceiling && !spec.skip(n);
      const inherited = carry[i - 1];
      return {
        ...(value ? { value } : {}),
        ...(i > 0 && inherited ? { inLevel: inherited } : {}),
        ...(isRoot ? {} : { outLevel: carry[i] }),
        struck: value !== undefined && own_.slice(i + 1).some((v) => v !== undefined),
        editable,
        ...(editable && !current
          ? {
              menuHeader:
                n.kind === "root"
                  ? t("gov.menuHeaderRoot")
                  : t("gov.menuHeader", { type: t(`gov.kind_${n.kind}`), name: n.label }),
            }
          : {}),
        ...(editable && i > 0 && inherited
          ? {
              inheritLabel: t("gov.inheritFrom", {
                source: source[i - 1] ?? t("gov.root"),
                level: tl(inherited),
              }),
            }
          : {}),
        ariaLabel: `${spec.label} · ${nameOf(n)}`,
      };
    });
    const row: CascadeRow = {
      key: spec.key,
      label: spec.hint ? (
        <Row align="center" gap="50">
          <span>{spec.label}</span>
          <Tooltip content={spec.hint} size="lg">
            <Button aria-label={spec.hint} icon="help" intent="ghost" size="sm" />
          </Tooltip>
        </Row>
      ) : (
        spec.label
      ),
      ...(spec.ceiling ? { lockedHint: t("gov.ceilingHint") } : {}),
      cells,
      ...(isRoot ? {} : { result: spec.result }),
      onPick: (columnKey: string, level: AutomationLevel | undefined) => {
        const target = chain.find((n) => n.id === columnKey);
        if (!target) return;
        spec.pick(
          target,
          level,
          `${spec.label} · ${nameOf(target)} → ${level ? tl(level) : t("gov.inherit")}`,
        );
      },
    };
    return { row, hasOwn: spec.own(node) !== undefined && !spec.skip(node) };
  };

  const specGroups: { key: (typeof AUTONOMY_ACTION_GROUPS)[number] | "work"; specs: RowSpec[] }[] =
    [
      ...AUTONOMY_ACTION_GROUPS.map((g) => ({
        key: g,
        specs: AUTONOMY_ACTION_IDS.filter((id) => AUTONOMY_ACTIONS[id].group === g).map(actionSpec),
      })),
      ...(isRoot ? [] : [{ key: "work" as const, specs: AUTOMATION_KEYS.map(capabilitySpec) }]),
    ];
  const groups: (CascadeGroup & { count: number })[] = specGroups
    .map((g) => {
      const rows = g.specs
        .map(toRow)
        .filter((r) => !only || isRoot || r.hasOwn)
        .map((r) => r.row);
      return {
        key: g.key,
        label: t(`gov.group_${g.key}`),
        rows,
        count: rows.length,
      };
    })
    .filter((g) => g.rows.length);
  const rowCount = groups.reduce((n, g) => n + g.count, 0);

  const setBranches = (next: Record<string, AutomationLevel>) =>
    onActions({ ...actions, pushBranches: next }, t("gov.saved"));
  const branchName = branch.trim();
  // A git branch name never contains whitespace.
  const branchValid = branchName !== "" && !/\s/.test(branchName);
  const labels = { manual: tl("manual"), semi: tl("semi"), auto: tl("auto") };

  return (
    <Stack data-testid={NodeCascadeTestId.Root} gap="200">
      <Row wrap align="center" gap="150">
        <Typography
          style={{ fontSize: "20px", letterSpacing: "-0.02em" }}
          type="h3"
          weight="semibold"
        >
          {nameOf(node)}
        </Typography>
        <Tag>{t(`gov.kind_${node.kind}`)}</Tag>
        <Container grow />
        {isRoot ? (
          <Typography size="sm" type="text" variant="secondary">
            {t.rich("gov.rootSummary", {
              count: belowCount,
              b: (c) => <strong>{c}</strong>,
            })}
          </Typography>
        ) : own > 0 ? (
          <>
            <Typography data-testid={NodeCascadeTestId.OwnCount} size="sm" type="text">
              {t.rich("gov.ownCount", { count: own, b: (c) => <strong>{c}</strong> })}
            </Typography>
            <Container data-testid={NodeCascadeTestId.OnlyOwn}>
              <SegmentedControl
                ariaLabel={t("gov.onlyOwn")}
                items={[
                  { value: "all", label: t("gov.filterAll") },
                  { value: "own", label: t("gov.filterOwn") },
                ]}
                onChange={(v) => setOnly(v === "own")}
                size="sm"
                value={only ? "own" : "all"}
              />
            </Container>
            <Button
              data-testid={NodeCascadeTestId.ResetAll}
              intent="secondary"
              onClick={() => onResetAll(node)}
              size="sm"
            >
              {t("gov.resetAll")}
            </Button>
          </>
        ) : null}
      </Row>

      {!isRoot && own === 0 ? (
        <Container data-testid={NodeCascadeTestId.Empty}>
          <DashedBanner>
            {t.rich("gov.emptyBanner", { name: nameOf(node), b: (c) => <strong>{c}</strong> })}
          </DashedBanner>
        </Container>
      ) : null}

      <CascadeMatrix
        addLabel={t("gov.add")}
        ariaLabel={t("gov.title")}
        columns={columns}
        firstHead={{
          small: t("gov.actionsHead"),
          label: t("gov.actionsCount", { count: rowCount }),
        }}
        groups={groups}
        levelLabels={labels}
        result={isRoot ? undefined : { small: t("gov.resultSmall"), label: t("gov.resultLabel") }}
      />

      <Typography size="sm" type="text" variant="secondary">
        {t("gov.alwaysAskNote")}
      </Typography>

      {isRoot ? null : (
        <Typography size="sm" type="text" variant="secondary">
          {t("gov.stageApprovalNote")}
        </Typography>
      )}

      {isRoot ? (
        <CascadeMatrix
          addLabel={t("gov.add")}
          ariaLabel={t("gov.branches")}
          columns={[{ key: "branch", type: "", name: "", current: true }]}
          footer={
            <Row align="center" gap="100">
              <Container padding={["100", "200"]}>
                <Row align="center" gap="100">
                  <Container width="240px">
                    <TextInputField
                      hideLabel
                      label={t("gov.branchName")}
                      onChange={(e) => setBranch(e.target.value)}
                      placeholder="release/*"
                      value={branch}
                    />
                  </Container>
                  <Button
                    data-testid={NodeCascadeTestId.BranchAdd}
                    disabled={!branchValid || branchName in actions.pushBranches}
                    intent="secondary"
                    onClick={() => {
                      setBranches({ ...actions.pushBranches, [branchName]: "semi" });
                      setBranch("");
                    }}
                    size="sm"
                  >
                    {t("gov.branchAdd")}
                  </Button>
                </Row>
              </Container>
            </Row>
          }
          groups={[
            {
              key: "branches",
              label: t("gov.branches"),
              rows: Object.entries(actions.pushBranches).map(([name, level]) => ({
                key: name,
                label: name,
                cells: [{ value: level, editable: true, ariaLabel: name }],
                trailing: (
                  <Button
                    aria-label={`${t("gov.branchRemove")} ${name}`}
                    data-testid={`${NodeCascadeTestId.BranchRemove}-${name}`}
                    icon="x"
                    intent="ghost"
                    onClick={() => {
                      const rest = { ...actions.pushBranches };
                      delete rest[name];
                      setBranches(rest);
                    }}
                    size="sm"
                  />
                ),
                onPick: (_column: string, next: AutomationLevel | undefined) => {
                  if (next) setBranches({ ...actions.pushBranches, [name]: next });
                },
              })),
            },
          ]}
          labelWidth={260}
          levelLabels={labels}
        />
      ) : null}
    </Stack>
  );
}
