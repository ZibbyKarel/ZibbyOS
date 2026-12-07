import type { KeyboardEvent, Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { formatFileSize } from "../../utils/formatFileSize";
import { iconForFile } from "../FilePreview/FilePreview";
import { Icon, type IconName } from "../Icon/Icon";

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

export enum FolderViewTestId {
  Root = "folder-view-root",
  Header = "folder-view-header",
  /** Suffixed with the entry key, e.g. `folder-view-entry-/Users/op/a.md`. */
  Entry = "folder-view-entry",
  Name = "folder-view-name",
  Empty = "folder-view-empty",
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
}

const glyph = (e: FolderViewEntry): IconName =>
  e.icon ?? (e.kind === "dir" ? "folder" : iconForFile(e.name));

const LIST_GRID = "grid grid-cols-[minmax(0,1fr)_72px_120px] items-center gap-[10px]";

/**
 * A browsable folder (Finder-like): a list (icon, name, size, modified) or a grid of icon tiles.
 * Each entry is a button — Enter / click opens it; Backspace or ⌘↑ inside the view calls `onUp`.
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
}: FolderViewProps) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!onUp) return;
    if (e.key === "Backspace" || (e.metaKey && e.key === "ArrowUp")) {
      e.preventDefault();
      onUp();
    }
  };
  const open = (entry: FolderViewEntry) => {
    if (!entry.disabled) onOpen(entry.key);
  };
  return (
    <div
      aria-label={ariaLabel}
      className="flex min-w-0 flex-col"
      data-testid={FolderViewTestId.Root}
      onKeyDown={onKeyDown}
      ref={ref}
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
              aria-disabled={e.disabled || undefined}
              className={cn(
                LIST_GRID,
                "w-full cursor-pointer appearance-none border-0 border-b border-line bg-transparent px-3 py-[7px] text-left text-[13px] text-ink hover:bg-panel-2 aria-disabled:cursor-default aria-disabled:text-ink-3",
                focusRing,
              )}
              data-testid={`${FolderViewTestId.Entry}-${e.key}`}
              key={e.key}
              onClick={() => open(e)}
              title={e.hint}
              type="button"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon name={glyph(e)} size="sm" tone={e.kind === "dir" ? "accent" : "dim"} />
                <span className="truncate" data-testid={FolderViewTestId.Name}>
                  {e.name}
                </span>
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
              aria-disabled={e.disabled || undefined}
              className={cn(
                "flex min-w-0 cursor-pointer appearance-none flex-col items-center gap-2 rounded-[10px] border-0 bg-transparent px-1 pt-3 pb-2.5 text-center text-[12px] text-ink-2 hover:bg-panel-2 hover:text-ink aria-disabled:cursor-default aria-disabled:text-ink-3",
                focusRing,
              )}
              data-testid={`${FolderViewTestId.Entry}-${e.key}`}
              key={e.key}
              onClick={() => open(e)}
              title={e.hint ?? e.name}
              type="button"
            >
              <span className="grid size-[44px] place-items-center rounded-[10px] border border-line-2 bg-panel-2">
                <Icon name={glyph(e)} size="lg" tone={e.kind === "dir" ? "accent" : "dim"} />
              </span>
              <span className="w-full truncate px-1" data-testid={FolderViewTestId.Name}>
                {e.name}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
