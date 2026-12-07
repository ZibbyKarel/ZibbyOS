"use client";

import { type KeyboardEvent, type ReactNode, type Ref, useRef } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { Icon } from "../Icon/Icon";

export enum TreeViewTestId {
  Root = "tree-view-root",
  /** Suffixed with the node id, e.g. `tree-view-row-vault:note`. */
  Row = "tree-view-row",
}

export interface TreeNode {
  id: string;
  label: string;
  /** Small marker before the label (a shape, an icon). */
  leading?: ReactNode;
  /** Right-aligned extra (a count, a badge). */
  trailing?: ReactNode;
  /** Emitted as `data-rk` so a detail sheet can anchor next to the row. */
  rowKey?: string;
  /** A branch: clicking toggles it instead of selecting. */
  children?: TreeNode[];
}

export interface TreeViewProps {
  nodes: TreeNode[];
  /** Accessible name of the tree. */
  label: string;
  selectedId?: string | null;
  /** Ids of the expanded branches (controlled). */
  expandedIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
  /** When given, nodes outside the set are dimmed (a search result view). */
  matchIds?: ReadonlySet<string>;
  /** Card-index look: 28px rows, vertical guide line + horizontal ticks for children (no depth padding). */
  guides?: boolean;
  /** A branch click selects it too: an unselected branch is selected (and expanded), the selected
   * one toggles. There is no separate chevron target, so a mouse cannot expand an unselected
   * branch without selecting it. The arrow keys still only expand and collapse. For trees whose branches carry
   * their own detail (an org tree), not just children. */
  selectableBranches?: boolean;
  ref?: Ref<HTMLDivElement>;
}

/** Indent per depth level, px. */
const INDENT = 13;

/**
 * Selectable, keyboard-navigable tree (ARIA `tree`): Up/Down move between visible rows,
 * Right expands / enters, Left collapses / goes to the parent, Enter or Space activates.
 * Controlled — the parent owns selection and expansion.
 */
export function TreeView({
  nodes,
  label,
  selectedId,
  expandedIds,
  onToggle,
  onSelect,
  matchIds,
  guides = false,
  selectableBranches = false,
  ref,
}: TreeViewProps) {
  const root = useRef<HTMLDivElement>(null);

  const rows = () => [...(root.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = rows();
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const cur = list[i];
    const expanded = cur?.getAttribute("aria-expanded");
    const toggle = () => {
      e.preventDefault();
      if (cur?.dataset.nodeId) onToggle(cur.dataset.nodeId);
    };
    const focus = (el: HTMLElement | undefined) => {
      if (!el) return;
      e.preventDefault();
      el.focus();
    };
    if (e.key === "ArrowDown") focus(list[i + 1]);
    else if (e.key === "ArrowUp") focus(list[i - 1]);
    else if (e.key === "Home") focus(list[0]);
    else if (e.key === "End") focus(list[list.length - 1]);
    else if (e.key === "ArrowRight" && expanded === "false") toggle();
    else if (e.key === "ArrowRight" && expanded === "true") focus(list[i + 1]);
    else if (e.key === "ArrowLeft") {
      if (expanded === "true") toggle();
      else {
        const level = Number(cur?.getAttribute("aria-level"));
        focus(
          [...list.slice(0, i)].reverse().find((r) => Number(r.getAttribute("aria-level")) < level),
        );
      }
    }
  };

  // The roving tab stop: the selected row, else its nearest rendered ancestor (a collapsed
  // parent), else the first row — so Tab can always reach the tree.
  const tabStop = (() => {
    const path = (list: TreeNode[], id: string): string[] => {
      for (const n of list) {
        if (n.id === id) return [n.id];
        const rest = path(n.children ?? [], id);
        if (rest.length) return [n.id, ...rest];
      }
      return [];
    };
    const ids = selectedId ? path(nodes, selectedId) : [];
    let stop = nodes[0]?.id;
    for (const [i, id] of ids.entries()) {
      stop = id;
      if (i < ids.length - 1 && !expandedIds.has(id)) break;
    }
    return stop;
  })();

  const renderNode = (node: TreeNode, depth: number): ReactNode => {
    const branch = node.children !== undefined;
    const open = branch && expandedIds.has(node.id);
    const selected = node.id === selectedId;
    const dim = matchIds !== undefined && !branch && !matchIds.has(node.id);
    return (
      <div key={node.id} role="none">
        <button
          aria-expanded={branch ? open : undefined}
          aria-level={depth + 1}
          aria-selected={selected}
          className={cn(
            "relative flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md pr-1 text-left text-[12.5px]",
            guides ? "h-[28px]" : "h-[27px]",
            guides &&
              depth > 0 &&
              "before:absolute before:-left-[10px] before:top-[14px] before:h-px before:w-[8px] before:bg-line-2",
            "text-ink-2 hover:bg-hover hover:text-ink",
            selected && "bg-hover font-medium text-ink shadow-[inset_2px_0_0_var(--color-ink)]",
            branch && "font-medium text-ink",
            dim && "opacity-40",
            focusRing,
          )}
          data-node-id={node.id}
          data-rk={node.rowKey}
          data-testid={`${TreeViewTestId.Row}-${node.id}`}
          onClick={() => {
            if (!branch) onSelect(node.id);
            else if (!selectableBranches || selected) onToggle(node.id);
            else {
              onSelect(node.id);
              if (!open) onToggle(node.id);
            }
          }}
          role="treeitem"
          style={{ paddingLeft: `${guides ? 8 : 4 + depth * INDENT}px` }}
          tabIndex={node.id === tabStop ? 0 : -1}
          type="button"
        >
          <span
            className={cn(
              "inline-flex w-3 flex-none text-ink-3 transition-transform motion-reduce:transition-none",
              open && "rotate-90",
            )}
          >
            {branch && <Icon name="chevron" size="xs" />}
          </span>
          {node.leading}
          <span className="min-w-0 flex-1 truncate">{node.label}</span>
          {node.trailing}
        </button>
        {open && (
          <div
            className={cn(
              guides &&
                "relative ml-[15px] pl-[10px] before:absolute before:bottom-[12px] before:left-0 before:top-[2px] before:w-px before:bg-line-2",
            )}
            role="group"
          >
            {node.children?.map((c) => renderNode(c, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      aria-label={label}
      data-testid={TreeViewTestId.Root}
      onKeyDown={onKeyDown}
      ref={(el) => {
        root.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      }}
      role="tree"
    >
      {nodes.map((n) => renderNode(n, 0))}
    </div>
  );
}
