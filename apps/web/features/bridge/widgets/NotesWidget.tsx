"use client";

import { Container, Icon, type TreeNode, TreeView, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useSetNotePinsMutation } from "../../notes/mutations";
import { branchIds, buildNoteTree, noteName } from "../../notes/noteTree";
import { useNotePinsQuery, useNoteTreeQuery } from "../../notes/queries";
import type { BridgeWidgetProps } from "./registry";
import { useWidgetReport } from "./useWidgetReport";

export enum NotesWidgetTestId {
  Empty = "notes-widget-empty",
}

/**
 * Kartotéka: the operator's pinned vault notes (mozek) as flat "icon + name" rows (a pin may carry
 * its own label). A row opens the note in the detail sheet (read, edit, save, rename link, unpin).
 * The header `+` switches to the whole vault as a folder tree, where a click pins / unpins instead.
 */
export function NotesWidget({
  widget,
  adding,
  onEmptyChange,
  onCountChange,
  selection,
  onOpen,
}: BridgeWidgetProps) {
  const t = useTranslations("bridge.widgets.notes");
  const pinsQuery = useNotePinsQuery();
  const treeQuery = useNoteTreeQuery(adding);
  const setPins = useSetNotePinsMutation();
  // Browse mode only: folders the operator opened (the whole vault starts collapsed).
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());

  const pins = useMemo(() => pinsQuery.data?.paths ?? [], [pinsQuery.data]);
  const labels = pinsQuery.data?.labels;
  const nodes = useMemo(
    () =>
      adding
        ? buildNoteTree(treeQuery.data?.paths ?? [], (p) => ({
            rowKey: `${widget.id}:${p}`,
            trailing: <Icon name="pin" size="xs" tone={pins.includes(p) ? "accent" : "faint"} />,
          }))
        : pins.map((p) => ({
            id: p,
            label: labels?.[p] ?? noteName(p),
            leading: <Icon name="doc" size="xs" />,
            rowKey: `${widget.id}:${p}`,
          })),
    [treeQuery.data, pins, labels, adding, widget.id],
  );
  const nodesWithMeta = useMemo(() => (adding ? withFolderCount(nodes) : nodes), [adding, nodes]);
  const expandedIds = useMemo(
    () => new Set(branchIds(nodes).filter((id) => opened.has(id))),
    [nodes, opened],
  );

  // `failed`: the empty hint must stay visible, so the widget never collapses as empty.
  useWidgetReport(
    { loading: pinsQuery.isPending, count: pins.length, you: 0, failed: true },
    { onEmptyChange, onCountChange },
  );

  const toggleFolder = (id: string) =>
    setOpened((o) => {
      const next = new Set(o);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const select = (path: string) => {
    if (adding) {
      setPins.mutate({
        body: {
          paths: pins.includes(path) ? pins.filter((p) => p !== path) : [...pins, path],
          labels,
        },
      });
      return;
    }
    onOpen({ kind: "vaultNote", id: path, widgetId: widget.id, key: `${widget.id}:${path}` });
  };

  if (nodes.length === 0)
    return (
      <Container padding={["100", "150"]}>
        <span data-testid={NotesWidgetTestId.Empty}>
          <Typography size="sm" type="note" variant="tertiary">
            {adding ? t("emptyVault") : t("empty")}
          </Typography>
        </span>
      </Container>
    );

  return (
    <Container padding={["50", "100"]}>
      {adding ? (
        <Container padding={["75", "100"]}>
          <Typography size="sm" type="note" variant="secondary">
            {t("browseBanner")}
          </Typography>
        </Container>
      ) : null}
      <TreeView
        guides
        expandedIds={expandedIds}
        label={t("treeLabel")}
        nodes={nodesWithMeta}
        onSelect={select}
        onToggle={toggleFolder}
        selectedId={!adding && selection?.kind === "vaultNote" ? selection.id : null}
      />
    </Container>
  );
}

/** Folder rows carry their child count as mono meta on the right. */
function withFolderCount(nodes: TreeNode[]): TreeNode[] {
  return nodes.map((n) =>
    n.children
      ? {
          ...n,
          children: withFolderCount(n.children),
          trailing: (
            <Typography mono type="micro" variant="tertiary">
              {n.children.length}
            </Typography>
          ),
        }
      : n,
  );
}
