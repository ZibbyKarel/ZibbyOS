"use client";

import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useDismissOnOutside } from "../../hooks/useDismissOnOutside";
import { cn } from "../../utils/cn";
import { focusRing, focusRingInset } from "../../utils/focus";
import { formatFileSize } from "../../utils/formatFileSize";
import { iconForFile } from "../FilePreview/FilePreview";
import { Icon, type IconName } from "../Icon/Icon";
import { MenuSurface } from "../MenuSurface/MenuSurface";

export type FolderViewMode = "list" | "icons";

export interface FolderViewEntry {
  /** Stable key (e.g. the entry's path); suffixes the row / tile test id. */
  key: string;
  name: string;
  kind: "file" | "dir";
  /** Bytes (list view, files). */
  size?: number;
  /** Pre-formatted modification time (list view). */
  modified?: string;
  /** Glyph override; default = folder for dirs, {@link iconForFile} for files. */
  icon?: IconName;
  /** Not openable here (stays focusable, `aria-disabled`). */
  disabled?: boolean;
  /** Tooltip, e.g. why it is disabled. */
  hint?: string;
}

/** One row of the right-click menu. */
export interface FolderViewMenuItem {
  /** Handed back to `onMenuSelect`; suffixes the item's test id. */
  id: string;
  label: string;
  icon?: IconName;
  /** Shortcut hint shown at the end of the row, e.g. "⌘C". */
  shortcut?: string;
  disabled?: boolean;
}

export enum FolderViewTestId {
  Root = "folder-view-root",
  Header = "folder-view-header",
  /** Suffixed with the entry key, e.g. `folder-view-entry-/Users/op/a.md`. */
  Entry = "folder-view-entry",
  Name = "folder-view-name",
  Empty = "folder-view-empty",
  /** The inline rename field that replaces the name of the entry being renamed. */
  RenameInput = "folder-view-rename-input",
  Menu = "folder-view-menu",
  /** Suffixed with the item id, e.g. `folder-view-menu-item-copy`. */
  MenuItem = "folder-view-menu-item",
}

export interface FolderViewProps {
  entries: FolderViewEntry[];
  view: FolderViewMode;
  onOpen: (key: string) => void;
  /** Backspace / ⌘↑ while focus is inside the view. */
  onUp?: () => void;
  emptyText?: string;
  nameLabel?: string;
  sizeLabel?: string;
  modifiedLabel?: string;
  /** Accessible name of the listing. */
  ariaLabel?: string;
  ref?: Ref<HTMLDivElement>;

  /**
   * Keys of the selected entries. Passing `selected` together with `onSelectionChange` turns on
   * Finder behaviour: click selects (⌘ / Ctrl toggles, Shift extends a range), double-click or
   * Enter opens, ↑ / ↓ move the selection, ⌘A selects all. Without them a click opens.
   */
  selected?: string[];
  onSelectionChange?: (keys: string[]) => void;
  /** Keys waiting to be moved (cut) — drawn dimmed. */
  cut?: string[];

  /** ⌘ / Ctrl + C / X / V while focus is inside the view (the host acts on its selection). */
  onCopy?: () => void;
  onCut?: () => void;
  onPaste?: () => void;
  /** F2 on the (first) selected entry — the host answers with `renamingKey`. */
  onRenameRequest?: (key: string) => void;

  /** The entry whose name is shown as an editable field. Enter / blur commit, Escape cancels. */
  renamingKey?: string | null;
  onRename?: (key: string, name: string) => void;
  onRenameCancel?: () => void;
  /** Accessible name of the rename field. */
  renameLabel?: string;

  /**
   * Right-click menu: rows for an entry (`key`) or for the empty background (`key` null). An
   * empty list shows no menu. `onMenuSelect` receives the picked item's id.
   */
  menuItems?: (key: string | null) => FolderViewMenuItem[];
  onMenuSelect?: (id: string, key: string | null) => void;

  /**
   * Makes the entries draggable. Called on drag start with the dragged keys (the whole selection
   * when the grabbed entry is part of it) and the event's `dataTransfer` to fill.
   */
  onEntryDragStart?: (keys: string[], dataTransfer: DataTransfer) => void;
}

const glyph = (e: FolderViewEntry): IconName =>
  e.icon ?? (e.kind === "dir" ? "folder" : iconForFile(e.name));

const LIST_GRID = "grid grid-cols-[minmax(0,1fr)_72px_120px] items-center gap-[10px]";

/** Selects the name without its extension, like Finder. */
function selectBaseName(input: HTMLInputElement) {
  const dot = input.value.lastIndexOf(".");
  input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
}

/** The name field of the entry being renamed. */
function RenameField({
  entry,
  label,
  onCommit,
  onCancel,
}: {
  entry: FolderViewEntry;
  label: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const done = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus();
    if (entry.kind === "dir") input.select();
    else selectBaseName(input);
  }, [entry.kind]);
  const finish = (commit: boolean, value: string) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(value);
    else onCancel();
  };
  return (
    <input
      aria-label={label}
      className={cn(
        "w-full min-w-0 rounded-[4px] border border-accent bg-panel px-1 py-0 text-[13px] text-ink",
        focusRing,
      )}
      data-testid={FolderViewTestId.RenameInput}
      defaultValue={entry.name}
      onBlur={(e) => finish(true, e.currentTarget.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Keep the view's shortcuts (⌘C, Backspace = up, …) out of the text field.
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true, e.currentTarget.value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false, e.currentTarget.value);
        }
      }}
      ref={ref}
      type="text"
    />
  );
}

/**
 * A browsable folder (Finder-like): a list (icon, name, size, modified) or a grid of icon tiles.
 * Each entry is a button — Enter / click opens it; Backspace or ⌘↑ inside the view calls `onUp`.
 * Opt in to more: selection (`selected` + `onSelectionChange`), clipboard shortcuts
 * (`onCopy` / `onCut` / `onPaste`), inline rename (`renamingKey`), a right-click menu
 * (`menuItems`) and dragging entries out (`onEntryDragStart`). The view holds no state of the
 * operations — the host does the work and re-renders.
 */
export function FolderView({
  entries,
  view,
  onOpen,
  onUp,
  emptyText = "This folder is empty.",
  nameLabel = "Name",
  sizeLabel = "Size",
  modifiedLabel = "Modified",
  ariaLabel = "Folder",
  ref,
  selected,
  onSelectionChange,
  cut = [],
  onCopy,
  onCut,
  onPaste,
  onRenameRequest,
  renamingKey = null,
  onRename,
  onRenameCancel,
  renameLabel = "Name",
  menuItems,
  onMenuSelect,
  onEntryDragStart,
}: FolderViewProps) {
  const selectable = selected !== undefined && onSelectionChange !== undefined;
  const selectedKeys = selected ?? [];
  const anchor = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<{ key: string | null; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useDismissOnOutside({ open: menu !== null, refs: [menuRef], onDismiss: () => setMenu(null) });

  const setRoot = (node: HTMLDivElement | null) => {
    rootRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };

  const keys = entries.map((e) => e.key);
  const select = (next: string[]) => onSelectionChange?.(next);

  const onEntryClick = (e: MouseEvent, entry: FolderViewEntry) => {
    if (!selectable) {
      if (!entry.disabled) onOpen(entry.key);
      return;
    }
    e.stopPropagation();
    if (e.shiftKey && anchor.current && keys.includes(anchor.current)) {
      const a = keys.indexOf(anchor.current);
      const b = keys.indexOf(entry.key);
      select(keys.slice(Math.min(a, b), Math.max(a, b) + 1));
      return;
    }
    anchor.current = entry.key;
    if (e.metaKey || e.ctrlKey) {
      select(
        selectedKeys.includes(entry.key)
          ? selectedKeys.filter((k) => k !== entry.key)
          : [...selectedKeys, entry.key],
      );
    } else {
      select([entry.key]);
    }
  };

  const open = (entry: FolderViewEntry) => {
    if (!entry.disabled) onOpen(entry.key);
  };

  const moveSelection = (delta: number, from: Element | null) => {
    if (keys.length === 0) return;
    const focused = from instanceof HTMLElement ? from.dataset.entryKey : undefined;
    const current = focused ?? selectedKeys.at(-1);
    const index = current ? keys.indexOf(current) : -1;
    const nextKey = keys[Math.min(keys.length - 1, Math.max(0, index + delta))];
    if (!nextKey) return;
    anchor.current = nextKey;
    select([nextKey]);
    const buttons = rootRef.current?.querySelectorAll<HTMLElement>("[data-entry-key]") ?? [];
    Array.from(buttons)
      .find((b) => b.dataset.entryKey === nextKey)
      ?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Escape" && menu) {
      e.stopPropagation();
      setMenu(null);
      return;
    }
    if (onUp && (e.key === "Backspace" || (e.metaKey && e.key === "ArrowUp"))) {
      e.preventDefault();
      onUp();
      return;
    }
    if (mod && !e.shiftKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "c" && onCopy) {
        e.preventDefault();
        return onCopy();
      }
      if (k === "x" && onCut) {
        e.preventDefault();
        return onCut();
      }
      if (k === "v" && onPaste) {
        e.preventDefault();
        return onPaste();
      }
      if (k === "a" && selectable) {
        e.preventDefault();
        return select(keys);
      }
    }
    if (e.key === "F2" && onRenameRequest) {
      const key = selectedKeys[0];
      if (key) {
        e.preventDefault();
        onRenameRequest(key);
      }
      return;
    }
    if (selectable && !mod && !e.shiftKey && !e.altKey) {
      const down = e.key === "ArrowDown" || (view === "icons" && e.key === "ArrowRight");
      const upKey = e.key === "ArrowUp" || (view === "icons" && e.key === "ArrowLeft");
      if (down || upKey) {
        e.preventDefault();
        moveSelection(down ? 1 : -1, document.activeElement);
      }
    }
  };

  const onEntryKeyDown = (e: KeyboardEvent<HTMLButtonElement>, entry: FolderViewEntry) => {
    // A native button turns Enter into a click; in selection mode Enter opens instead.
    if (selectable && e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      open(entry);
    }
  };

  const onContextMenu = (e: MouseEvent, key: string | null) => {
    if (!menuItems) return;
    const rows = menuItems(key);
    if (rows.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (key && selectable && !selectedKeys.includes(key)) {
      anchor.current = key;
      select([key]);
    }
    setMenu({ key, x: e.clientX, y: e.clientY });
  };

  const onDragStart = (e: DragEvent, entry: FolderViewEntry) => {
    if (!onEntryDragStart) return;
    const dragged =
      selectable && selectedKeys.includes(entry.key) && selectedKeys.length > 1
        ? selectedKeys
        : [entry.key];
    onEntryDragStart(dragged, e.dataTransfer);
  };

  const renderName = (entry: FolderViewEntry) =>
    renamingKey === entry.key && onRename ? (
      <RenameField
        entry={entry}
        label={renameLabel}
        onCancel={() => onRenameCancel?.()}
        onCommit={(name) => onRename(entry.key, name)}
      />
    ) : null;

  const entryProps = (entry: FolderViewEntry) => ({
    "aria-disabled": entry.disabled || undefined,
    "aria-pressed": selectable ? selectedKeys.includes(entry.key) : undefined,
    "data-entry-key": entry.key,
    "data-testid": `${FolderViewTestId.Entry}-${entry.key}`,
    draggable: onEntryDragStart ? true : undefined,
    onClick: (e: MouseEvent) => onEntryClick(e, entry),
    onContextMenu: (e: MouseEvent) => onContextMenu(e, entry.key),
    onDoubleClick: selectable ? () => open(entry) : undefined,
    onDragStart: (e: DragEvent) => onDragStart(e, entry),
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => onEntryKeyDown(e, entry),
    type: "button" as const,
  });
  const stateClass = (entry: FolderViewEntry) =>
    cn(selectable && "aria-pressed:bg-accent-soft", cut.includes(entry.key) && "opacity-50");

  const menuRows = menu && menuItems ? menuItems(menu.key) : [];

  return (
    <div
      aria-label={ariaLabel}
      className="flex min-w-0 flex-col"
      data-testid={FolderViewTestId.Root}
      onClick={() => {
        if (selectable && selectedKeys.length > 0) select([]);
      }}
      onContextMenu={(e) => onContextMenu(e, null)}
      onKeyDown={onKeyDown}
      ref={setRoot}
      role="group"
    >
      {entries.length === 0 ? (
        <p
          className="m-0 px-3 py-6 text-center text-[12.5px] text-ink-3"
          data-testid={FolderViewTestId.Empty}
        >
          {emptyText}
        </p>
      ) : view === "list" ? (
        <>
          <div
            className={cn(
              LIST_GRID,
              "border-b border-line px-3 pb-1.5 font-mono text-[10.5px] uppercase tracking-[0.04em] text-ink-3",
            )}
            data-testid={FolderViewTestId.Header}
          >
            <span>{nameLabel}</span>
            <span className="text-right">{sizeLabel}</span>
            <span className="text-right">{modifiedLabel}</span>
          </div>
          {entries.map((e) => (
            <button
              {...entryProps(e)}
              className={cn(
                LIST_GRID,
                "w-full cursor-pointer appearance-none border-0 border-b border-line bg-transparent px-3 py-[7px] text-left text-[13px] text-ink hover:bg-panel-2 aria-disabled:cursor-default aria-disabled:text-ink-3",
                stateClass(e),
                focusRing,
              )}
              key={e.key}
              title={e.hint}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon name={glyph(e)} size="sm" tone={e.kind === "dir" ? "accent" : "dim"} />
                {renderName(e) ?? (
                  <span className="truncate" data-testid={FolderViewTestId.Name}>
                    {e.name}
                  </span>
                )}
              </span>
              <span className="text-right font-mono text-[11px] text-ink-3">
                {e.size === undefined ? "" : formatFileSize(e.size)}
              </span>
              <span className="truncate text-right font-mono text-[11px] text-ink-3">
                {e.modified}
              </span>
            </button>
          ))}
        </>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-[6px] p-1">
          {entries.map((e) => (
            <button
              {...entryProps(e)}
              className={cn(
                "flex min-w-0 cursor-pointer appearance-none flex-col items-center gap-2 rounded-[10px] border-0 bg-transparent px-1 pt-3 pb-2.5 text-center text-[12px] text-ink-2 hover:bg-panel-2 hover:text-ink aria-disabled:cursor-default aria-disabled:text-ink-3",
                stateClass(e),
                focusRing,
              )}
              key={e.key}
              title={e.hint ?? e.name}
            >
              <span className="grid size-[44px] place-items-center rounded-[10px] border border-line-2 bg-panel-2">
                <Icon name={glyph(e)} size="lg" tone={e.kind === "dir" ? "accent" : "dim"} />
              </span>
              {renderName(e) ?? (
                <span className="w-full truncate px-1" data-testid={FolderViewTestId.Name}>
                  {e.name}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {menu &&
        menuRows.length > 0 &&
        typeof document !== "undefined" &&
        createPortal(
          <MenuSurface
            aria-label={ariaLabel}
            data-testid={FolderViewTestId.Menu}
            placement="fixed"
            ref={menuRef}
            role="menu"
            style={{ left: menu.x, top: menu.y, minWidth: 180 }}
          >
            {menuRows.map((row) => (
              <button
                className={cn(
                  "flex w-full cursor-pointer appearance-none items-center gap-2 border-0 bg-transparent px-3 py-[7px] text-left text-[13px] text-ink hover:bg-panel-2 disabled:cursor-default disabled:text-ink-3 disabled:hover:bg-transparent",
                  focusRingInset,
                )}
                data-testid={`${FolderViewTestId.MenuItem}-${row.id}`}
                disabled={row.disabled}
                key={row.id}
                onClick={() => {
                  setMenu(null);
                  onMenuSelect?.(row.id, menu.key);
                }}
                role="menuitem"
                type="button"
              >
                {row.icon ? <Icon name={row.icon} size="sm" tone="dim" /> : null}
                <span className="flex-1 truncate">{row.label}</span>
                {row.shortcut ? (
                  <span className="font-mono text-[11px] text-ink-3">{row.shortcut}</span>
                ) : null}
              </button>
            ))}
          </MenuSurface>,
          document.body,
        )}
    </div>
  );
}
