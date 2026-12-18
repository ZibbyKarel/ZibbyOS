"use client";

import {
  AUTOMATION_KEYS,
  AUTONOMY_ACTION_IDS,
  type AutonomyActions,
  type AutonomyAutomation,
  NO_ACTION_OVERRIDES,
} from "@zibby/contracts";
import {
  Button,
  CascadeLegend,
  Container,
  Divider,
  MenuSurface,
  Panel,
  Row,
  ScopeList,
  SearchInput,
  Stack,
  TextInputField,
  Tooltip,
  Typography,
  ZibbyIconButton,
  ZibbyToast,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCompaniesQuery } from "../../companies";
import { useProjectsQuery } from "../../projects";
import { useTeamsQuery } from "../../teams";
import { EMPTY_AUTOMATION } from "../autonomy";
import { NodeCascade } from "../components/NodeCascade";
import {
  type GovNode,
  buildGovernanceTree,
  chainOf,
  matchIds,
  overrideCount,
  setAction,
  setCapability,
} from "../governance";
import { saveOperatorToken, useHasOperatorToken } from "../hooks/useHasOperatorToken";
import { useSaveActions } from "../hooks/useSaveActions";
import { type SaveResult, useSaveAutomation } from "../hooks/useSaveAutomation";
import { useSaveGovernance } from "../hooks/useSaveGovernance";
import { useAutonomyQuery } from "../queries";

export enum AutonomyScreenTestId {
  Root = "autonomy-screen",
  Unlock = "autonomy-unlock",
  UnlockInput = "autonomy-unlock-input",
  UnlockSave = "autonomy-unlock-save",
  Toast = "autonomy-toast",
  Tree = "autonomy-tree",
  Legend = "autonomy-legend",
  Search = "autonomy-search",
  Lock = "autonomy-lock",
  Relock = "autonomy-relock",
  /** The selected node's settings pane. */
  Node = "autonomy-node",
}

interface ToastState {
  message: string;
  undo?: () => void;
}

const TOAST_MS = 6000;
const ROOT = "root";

/** The nodes in `keep` only (a search result); a node left without children becomes a leaf. */
const prune = (nodes: GovNode[], keep: ReadonlySet<string>): GovNode[] =>
  nodes
    .filter((n) => keep.has(n.id))
    .map((n) => {
      const children = n.children ? prune(n.children, keep) : [];
      return { ...n, children: children.length ? children : undefined };
    });

const flatten = (nodes: GovNode[], depth = 0): { node: GovNode; depth: number }[] =>
  nodes.flatMap((n) => [{ node: n, depth }, ...flatten(n.children ?? [], depth + 1)]);

/**
 * `/governance/autonomy` - what ZIBBY may do on its own, per company › team › project, as a
 * cascade: the rail picks a node, the pane shows its chain Všude → … → node as columns. Running
 * or pausing ZIBBY is the top bar's job, not this page's.
 */
export function AutonomyScreen() {
  const t = useTranslations("autonomy");
  const tl = useTranslations("autonomyLevel");
  const { data: companies = [] } = useCompaniesQuery();
  const { data: teams = [] } = useTeamsQuery();
  const { data: projects = [] } = useProjectsQuery();
  const { data: status } = useAutonomyQuery();
  const hasToken = useHasOperatorToken();
  const [toast, setToast] = useState<ToastState | null>(null);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(ROOT);
  const [lockOpen, setLockOpen] = useState(false);
  const lockRef = useRef<HTMLElement>(null);
  const [saving, setSaving] = useState(false);
  const saveActions = useSaveActions();
  const saveAutomation = useSaveAutomation();
  const saveGovernance = useSaveGovernance();

  const actions = status?.actions ?? NO_ACTION_OVERRIDES;
  const automation = status?.automation ?? EMPTY_AUTOMATION;
  const tree = useMemo(
    () => buildGovernanceTree(companies, teams, projects),
    [companies, teams, projects],
  );
  const matches = useMemo(() => (query.trim() ? matchIds(tree, query) : null), [tree, query]);
  const shown = matches ? prune(tree, matches) : tree;
  const chain = chainOf(tree, selected);
  const node = chain.at(-1);
  const label = (n: GovNode) => (n.kind === "root" ? t("gov.root") : n.label);
  const belowCount = flatten(tree).reduce(
    (sum, { node: n }) => (n.kind === "root" ? sum : sum + overrideCount(n, actions, automation)),
    0,
  );
  const scopes = flatten(shown).map(({ node: n, depth }) => {
    const count = overrideCount(n, actions, automation);
    return {
      id: n.id,
      label: label(n),
      type: t(`gov.kind_${n.kind}`),
      depth,
      ...(count ? { count, countAriaLabel: t("gov.overrides", { count }) } : {}),
    };
  });

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(id);
  }, [toast]);

  // The lock popover closes on an outside click and on Escape.
  useEffect(() => {
    if (!lockOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!lockRef.current?.contains(e.target as Node)) setLockOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setLockOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [lockOpen]);

  // A save toasts its message with an undo that writes the previous value back; a 401 means the
  // change raised something without the operator token.
  const persist = useCallback(
    async (save: () => Promise<SaveResult>, message: string, undo?: () => void) => {
      setSaving(true);
      const result = await save();
      setSaving(false);
      if (result === "locked") setLockOpen(true);
      setToast(
        result === "ok"
          ? { message, ...(undo ? { undo } : {}) }
          : { message: result === "locked" ? t("saveLocked") : t("failed") },
      );
    },
    [t],
  );
  const onActions = (next: AutonomyActions, message: string) => {
    if (saving) return;
    const before = actions;
    void persist(
      () => saveActions(next),
      message,
      () => void persist(() => saveActions(before), t("undone")),
    );
  };
  const onAutomation = (next: AutonomyAutomation, message: string) => {
    if (saving) return;
    const before = automation;
    void persist(
      () => saveAutomation(next),
      message,
      () => void persist(() => saveAutomation(before), t("undone")),
    );
  };
  // Both trees go in one request: a second save would hit the `saving` guard and be dropped.
  const onResetAll = (n: GovNode) => {
    if (saving) return;
    const beforeActions = actions;
    const beforeAutomation = automation;
    const nextActions = AUTONOMY_ACTION_IDS.reduce(
      (a, id) => setAction(a, n, id, undefined),
      actions,
    );
    const nextAutomation = AUTOMATION_KEYS.reduce(
      (a, key) => setCapability(a, n, key, undefined),
      automation,
    );
    void persist(
      () => saveGovernance(nextActions, nextAutomation),
      t("gov.resetDone", { name: label(n) }),
      () => void persist(() => saveGovernance(beforeActions, beforeAutomation), t("undone")),
    );
  };

  return (
    <Container data-testid={AutonomyScreenTestId.Root} padding={["300", "350"]}>
      <Panel padding="0">
        <Row align="center" gap="150">
          <Container height="56px" padding={["0", "300"]}>
            <Row fill align="center" gap="100">
              <Typography style={{ letterSpacing: "-0.02em" }} type="subtitle">
                {t("gov.title")}
              </Typography>
              <Tooltip content={`${t("gov.how")} ${t("gov.howWork")}`} side="bottom" size="lg">
                <ZibbyIconButton icon="help" label={t("gov.howLabel")} />
              </Tooltip>
            </Row>
          </Container>
          <Container grow />
          <Container padding={["0", "250", "0", "0"]} position="relative" ref={lockRef}>
            <Button
              aria-expanded={lockOpen}
              data-testid={AutonomyScreenTestId.Lock}
              icon="lock"
              intent={hasToken ? "secondary" : "amber"}
              onClick={() => setLockOpen((o) => !o)}
            >
              {hasToken ? t("gov.unlocked") : t("unlock")}
            </Button>
            {lockOpen ? (
              <MenuSurface align="end">
                <Container padding="150" width="300px">
                  {hasToken ? (
                    <Button
                      data-testid={AutonomyScreenTestId.Relock}
                      intent="secondary"
                      onClick={() => {
                        saveOperatorToken("");
                        setLockOpen(false);
                      }}
                      size="sm"
                    >
                      {t("gov.relock")}
                    </Button>
                  ) : (
                    <Stack data-testid={AutonomyScreenTestId.Unlock} gap="100">
                      <Typography size="sm" type="text" variant="secondary">
                        {t("operatorToken")}
                      </Typography>
                      <Row align="center" gap="100">
                        <Container grow>
                          <TextInputField
                            hideLabel
                            autoComplete="off"
                            data-testid={AutonomyScreenTestId.UnlockInput}
                            label={t("operatorToken")}
                            onChange={(e) => setTyped(e.target.value)}
                            placeholder="zby_op_…"
                            type="password"
                            value={typed}
                          />
                        </Container>
                        <Button
                          data-testid={AutonomyScreenTestId.UnlockSave}
                          disabled={typed.trim() === ""}
                          intent="primary"
                          onClick={() => {
                            saveOperatorToken(typed);
                            setTyped("");
                            setLockOpen(false);
                          }}
                          size="sm"
                        >
                          {t("unlock")}
                        </Button>
                      </Row>
                    </Stack>
                  )}
                </Container>
              </MenuSurface>
            ) : null}
          </Container>
        </Row>
        <Divider />
        <Container>
          <Row align="stretch" gap="0">
            <Container shrink={false} width="270px">
              <Container maxHeight="100vh" overflowY="auto" position="sticky" top="0">
                <Stack gap="0">
                  <Container padding={["150", "150", "100", "150"]}>
                    <SearchInput
                      ariaLabel={t("gov.search")}
                      data-testid={AutonomyScreenTestId.Search}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={t("gov.search")}
                      value={query}
                    />
                  </Container>
                  <Stack grow minH0 data-testid={AutonomyScreenTestId.Tree}>
                    <ScopeList
                      ariaLabel={t("gov.title")}
                      items={scopes}
                      onSelect={setSelected}
                      selectedId={selected}
                    />
                  </Stack>
                  <Container data-testid={AutonomyScreenTestId.Legend}>
                    <CascadeLegend
                      inherit={t("gov.legendInherit")}
                      levels={{ manual: tl("manual"), semi: tl("semi"), auto: tl("auto") }}
                      overridden={t("gov.legendOverridden")}
                      own={t("gov.legendOwn")}
                    />
                  </Container>
                </Stack>
              </Container>
            </Container>
            <Divider orientation="vertical" />
            <Container grow minW0 padding={["0", "300", "500", "300"]}>
              {node ? (
                <Container data-testid={AutonomyScreenTestId.Node} padding={["250", "0", "0", "0"]}>
                  <NodeCascade
                    actions={actions}
                    automation={automation}
                    belowCount={belowCount}
                    chain={chain}
                    key={node.id}
                    onActions={onActions}
                    onAutomation={onAutomation}
                    onResetAll={onResetAll}
                    onSelect={setSelected}
                  />
                </Container>
              ) : null}
            </Container>
          </Row>
        </Container>
      </Panel>

      {toast ? (
        <Container
          bottom="24px"
          left="0"
          pointerEvents="none"
          position="fixed"
          right="0"
          zIndex={60}
        >
          <Row justify="center">
            <Container pointerEvents="auto">
              <div data-testid={AutonomyScreenTestId.Toast}>
                <ZibbyToast
                  actionLabel={toast.undo ? t("undo") : undefined}
                  message={toast.message}
                  onAction={
                    toast.undo
                      ? () => {
                          toast.undo?.();
                          setToast(null);
                        }
                      : undefined
                  }
                />
              </div>
            </Container>
          </Row>
        </Container>
      ) : null}
    </Container>
  );
}
