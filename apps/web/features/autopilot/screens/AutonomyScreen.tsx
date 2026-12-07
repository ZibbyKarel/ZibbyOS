"use client";

import {
  type AutonomyActions,
  type AutopilotAutomation,
  NO_ACTION_OVERRIDES,
} from "@zibby/contracts";
import {
  Button,
  Container,
  Icon,
  Panel,
  RailSplit,
  Row,
  SearchInput,
  SegmentedControl,
  Stack,
  Tag,
  TextInputField,
  type TreeNode,
  TreeView,
  Typography,
  ZibbyToast,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useCompaniesQuery } from "../../companies";
import { useProjectsQuery } from "../../projects";
import { useTeamsQuery } from "../../teams";
import { type GovNode, buildGovernanceTree, chainOf, matchIds, overrideCount } from "../governance";
import { NodeSettings } from "../components/NodeSettings";
import { saveOperatorToken, useHasOperatorToken } from "../hooks/useHasOperatorToken";
import { useSaveActions } from "../hooks/useSaveActions";
import { type SaveResult, useSaveAutomation } from "../hooks/useSaveAutomation";
import { usePauseSwitch } from "../hooks/usePauseSwitch";
import { useSetAutopilotMutation } from "../mutations";
import { useAutopilotQuery } from "../queries";

export enum AutonomyScreenTestId {
  Root = "autonomy-screen",
  Unlock = "autonomy-unlock",
  UnlockInput = "autonomy-unlock-input",
  UnlockSave = "autonomy-unlock-save",
  Toast = "autonomy-toast",
  Tree = "autonomy-tree",
  Search = "autonomy-search",
  PauseSwitch = "autonomy-pause-switch",
  /** The selected node's settings pane. */
  Node = "autonomy-node",
}

interface ToastState {
  message: string;
  undo?: () => void;
}

const TOAST_MS = 6000;
const ROOT = "root";

const branchIds = (nodes: GovNode[]): string[] =>
  nodes.flatMap((n) => (n.children ? [n.id, ...branchIds(n.children)] : []));

/** The nodes in `keep` only (a search result); a node left without children becomes a leaf. */
const prune = (nodes: GovNode[], keep: ReadonlySet<string>): GovNode[] =>
  nodes
    .filter((n) => keep.has(n.id))
    .map((n) => {
      const children = n.children ? prune(n.children, keep) : [];
      return { ...n, children: children.length ? children : undefined };
    });

/**
 * `/governance/autonomy` - what ZIBBY may do on its own, per company › team › project. The tree
 * on the left picks a node, the right pane shows that node's settings. The header switch pauses
 * (no token) or resumes (operator token; a 401 toasts and the unlock row stores one).
 */
export function AutonomyScreen() {
  const t = useTranslations("autopilot");
  const { data: companies = [] } = useCompaniesQuery();
  const { data: teams = [] } = useTeamsQuery();
  const { data: projects = [] } = useProjectsQuery();
  const { data: status } = useAutopilotQuery();
  const hasToken = useHasOperatorToken();
  const sw = usePauseSwitch();
  const set = useSetAutopilotMutation();
  const [toast, setToast] = useState<ToastState | null>(null);
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(ROOT);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set([ROOT]));
  const [saving, setSaving] = useState(false);
  const saveActions = useSaveActions();
  const saveAutomation = useSaveAutomation();

  const actions = status?.actions ?? NO_ACTION_OVERRIDES;
  const automation = sw.automation;
  const tree = useMemo(
    () => buildGovernanceTree(companies, teams, projects),
    [companies, teams, projects],
  );
  const matches = useMemo(() => (query.trim() ? matchIds(tree, query) : null), [tree, query]);
  const shown = matches ? prune(tree, matches) : tree;
  const expanded = matches ? new Set(branchIds(shown)) : open;
  const chain = chainOf(tree, selected);
  const label = (n: GovNode) => (n.kind === "root" ? t("gov.root") : n.label);

  const toNodes = (nodes: GovNode[]): TreeNode[] =>
    nodes.map((n) => {
      const count = overrideCount(n, actions, automation);
      return {
        id: n.id,
        label: label(n),
        ...(count
          ? { trailing: <Tag aria-label={t("gov.overrides", { count })}>{count}</Tag> }
          : {}),
        ...(n.children ? { children: toNodes(n.children) } : {}),
      };
    });

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(id);
  }, [toast]);

  /** Pausing needs no token, resuming does; both send an explicit value, so a retry never flips back. */
  const onPause = (value: string) =>
    set.mutate(
      { body: { paused: value === "paused" } },
      {
        onError: (e) =>
          setToast({ message: isOperatorTokenError(e) ? t("saveLocked") : t("failed") }),
      },
    );

  // A save toasts its message with an undo that writes the previous value back; a 401 means the
  // change raised something without the operator token.
  const persist = useCallback(
    async (save: () => Promise<SaveResult>, message: string, undo?: () => void) => {
      setSaving(true);
      const result = await save();
      setSaving(false);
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
  const onAutomation = (next: AutopilotAutomation, message: string) => {
    if (saving) return;
    const before = automation;
    void persist(
      () => saveAutomation(next),
      message,
      () => void persist(() => saveAutomation(before), t("undone")),
    );
  };

  const node = chain.at(-1);

  return (
    <Container data-testid={AutonomyScreenTestId.Root} padding={["300", "350"]}>
      <Stack gap="200">
        <Row wrap align="end" gap="300" justify="between">
          <Stack gap="50">
            <Typography type="h2">{t("gov.title")}</Typography>
            <Typography type="text" variant="secondary">
              {t("gov.intro")}
            </Typography>
          </Stack>
          <Container data-testid={AutonomyScreenTestId.PauseSwitch}>
            <SegmentedControl
              ariaLabel={t("gov.title")}
              items={[
                {
                  value: "running",
                  label: t("gov.running"),
                  dot: "working",
                  disabled: set.isPending,
                },
                { value: "paused", label: t("gov.paused"), dot: "idle", disabled: set.isPending },
              ]}
              onChange={onPause}
              value={sw.paused ? "paused" : "running"}
            />
          </Container>
        </Row>

        {!hasToken ? (
          <Panel padding="100">
            <Row wrap align="center" data-testid={AutonomyScreenTestId.Unlock} gap="100">
              <Icon name="lock" size="sm" />
              <Typography size="sm" type="text" variant="secondary">
                {t("unlockLine")}
              </Typography>
              <Container width="220px">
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
                }}
                size="sm"
              >
                {t("unlock")}
              </Button>
            </Row>
          </Panel>
        ) : null}

        <Panel padding="0">
          <RailSplit
            rail={
              <Container padding="100">
                <Stack gap="100">
                  <SearchInput
                    ariaLabel={t("gov.search")}
                    data-testid={AutonomyScreenTestId.Search}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("gov.search")}
                    value={query}
                  />
                  <Container data-testid={AutonomyScreenTestId.Tree}>
                    <TreeView
                      guides
                      selectableBranches
                      expandedIds={expanded}
                      label={t("gov.title")}
                      nodes={toNodes(shown)}
                      onSelect={setSelected}
                      onToggle={(id) =>
                        setOpen((prev) => {
                          const next = new Set(prev);
                          if (!next.delete(id)) next.add(id);
                          return next;
                        })
                      }
                      selectedId={selected}
                    />
                  </Container>
                </Stack>
              </Container>
            }
          >
            {node ? (
              <Stack data-testid={AutonomyScreenTestId.Node} gap="200">
                <Stack gap="50">
                  <Row align="center" gap="100">
                    <Typography type="h3">{label(node)}</Typography>
                    <Tag>{t(`gov.kind_${node.kind}`)}</Tag>
                  </Row>
                  <Typography size="sm" type="text" variant="secondary">
                    {chain.map(label).join(" › ")}
                  </Typography>
                </Stack>
                <NodeSettings
                  actions={actions}
                  automation={automation}
                  chain={chain}
                  node={node}
                  onActions={onActions}
                  onAutomation={onAutomation}
                />
              </Stack>
            ) : null}
          </RailSplit>
        </Panel>
      </Stack>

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
