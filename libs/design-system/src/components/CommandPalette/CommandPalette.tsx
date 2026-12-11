"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "../../utils/cn";
import { focusRingInset } from "../../utils/focus";
import { useOverlayStack } from "../../hooks/useOverlayStack";
import { Icon, type IconName } from "../Icon/Icon";
import { Kbd } from "../Kbd/Kbd";
import { captionClass } from "../SectionLabel/SectionLabel";

export enum CommandPaletteTestId {
  Overlay = "command-palette-overlay",
  Root = "command-palette-root",
  Input = "command-palette-input",
  Spinner = "command-palette-spinner",
  List = "command-palette-list",
  Group = "command-palette-group",
  GroupLabel = "command-palette-group-label",
  Item = "command-palette-item",
  Empty = "command-palette-empty",
  Footer = "command-palette-footer",
  Match = "command-palette-match",
}

/** A single result row. `id` is unique within its group. */
export interface CommandPaletteItem {
  id: string;
  /** Leading category label (DS App mock: "PAGE" / "AGENT" / "TASK" / "/COMMAND"). */
  kind: string;
  label: string;
  /** Trailing meta (a department code, a shortcut, a timestamp). */
  meta?: string;
  /** Leading 22px glyph (e.g. one per entity kind). */
  icon?: IconName;
  /** Keyboard shortcut chips shown far right, e.g. `["⌥", "N"]`. */
  shortcut?: string[];
  /** Informational only — the consumer's own `onSelect` performs navigation. */
  href?: string;
  /** Fired when the row is activated (click, or Enter while highlighted). */
  onSelect?: () => void;
}

export interface CommandPaletteGroup {
  label: string;
  items: CommandPaletteItem[];
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: CommandPaletteGroup[];
  query: string;
  onQueryChange: (query: string) => void;
  loading?: boolean;
  /** Placeholder text for the search field. */
  placeholder?: string;
  /** Accessible label for the search field. */
  ariaLabel?: string;
  /** Message shown when the query is non-empty but produced no hits. */
  emptyLabel?: string;
  /** Sentence under {@link emptyLabel}, e.g. what to try instead. */
  emptyHint?: string;
  /** Footer key hints. */
  hintLabels?: { select: string; open: string; close: string };
}

/** The label with the first case-insensitive match of `query` in bold, the rest ink-2. */
function MatchedLabel({ label, query }: { label: string; query: string }) {
  const q = query.trim();
  const at = q ? label.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return <>{label}</>;
  return (
    <>
      {label.slice(0, at)}
      <b className="font-semibold text-ink" data-testid={CommandPaletteTestId.Match}>
        {label.slice(at, at + q.length)}
      </b>
      {label.slice(at + q.length)}
    </>
  );
}

interface FlatItem {
  groupIndex: number;
  itemIndex: number;
}

/**
 * The centred top overlay (DS App mock's "Command palette", `⌘K`) — grouped
 * results with full keyboard navigation (`↑`/`↓`/`Enter`/`Escape`). The
 * consumer binds the `⌘K` shortcut and controls `open`/`query` (this component
 * owns no state beyond the active row). Reuses {@link SearchMenu}'s keyboard-nav
 * and row-highlight conventions internally, laid out as its own centred, full
 * panel instead of an anchored dropdown.
 */
export function CommandPalette({
  open,
  onOpenChange,
  groups,
  query,
  onQueryChange,
  loading = false,
  placeholder = "Jump to a page, department, agent, task or /command",
  ariaLabel = "Command palette",
  emptyLabel = "No results",
  emptyHint,
  hintLabels = { select: "select", open: "open", close: "close" },
}: CommandPaletteProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();
  const [activeIndex, setActiveIndex] = useState(0);
  const { isTopmost } = useOverlayStack(open);

  const flat = useMemo<FlatItem[]>(
    () =>
      groups.flatMap((group, groupIndex) =>
        group.items.map((_, itemIndex) => ({ groupIndex, itemIndex })),
      ),
    [groups],
  );

  const hasQuery = query.trim() !== "";
  const showEmpty = hasQuery && !loading && flat.length === 0;
  const activeRow = flat.length === 0 ? -1 : Math.min(activeIndex, flat.length - 1);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (!isTopmost()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onOpenChange(false);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, isTopmost, onOpenChange]);

  if (!open) return null;

  const select = (flatItem: FlatItem) => {
    const item = groups[flatItem.groupIndex]?.items[flatItem.itemIndex];
    item?.onSelect?.();
    onOpenChange(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (flat.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % flat.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + flat.length) % flat.length);
    } else if (e.key === "Enter") {
      const active = flat[activeRow];
      if (active) {
        e.preventDefault();
        select(active);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-center bg-[var(--color-overlay)] pt-[120px]"
      data-testid={CommandPaletteTestId.Overlay}
      onClick={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
      role="presentation"
    >
      <div
        aria-modal
        aria-label={ariaLabel}
        className="relative flex h-fit w-[600px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl border border-line bg-sheet shadow-pop"
        data-testid={CommandPaletteTestId.Root}
        ref={rootRef}
        role="dialog"
      >
        <div className="flex items-center gap-2.5 border-b border-line px-3.5">
          <Kbd>⌘K</Kbd>
          <input
            aria-activedescendant={flat[activeRow] ? `${listboxId}-${activeRow}` : undefined}
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-expanded={flat.length > 0}
            aria-label={ariaLabel}
            autoComplete="off"
            className={cn(
              "h-12 flex-1 min-w-0 bg-transparent text-base text-foreground",
              // The input is the palette's only, always-focused field (caret shows
              // focus) — a square inset ring would just box the header row.
              "placeholder:text-foreground-faint outline-none",
            )}
            data-testid={CommandPaletteTestId.Input}
            onChange={(e) => {
              onQueryChange(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            ref={inputRef}
            role="combobox"
            type="text"
            value={query}
          />
          {loading && (
            <span
              className="inline-flex animate-spin motion-reduce:animate-none"
              data-testid={CommandPaletteTestId.Spinner}
            >
              <Icon name="retry" size="sm" tone="faint" />
            </span>
          )}
        </div>

        <div
          className="max-h-[420px] overflow-y-auto p-1.5"
          data-testid={CommandPaletteTestId.List}
          id={listboxId}
          role="listbox"
        >
          {showEmpty ? (
            <div className="px-4 py-8 text-center" data-testid={CommandPaletteTestId.Empty}>
              <p className="text-[14px] font-semibold text-ink">{emptyLabel}</p>
              {emptyHint ? <p className="mt-1 text-[12.5px] text-ink-2">{emptyHint}</p> : null}
            </div>
          ) : (
            groups
              .filter((group) => group.items.length > 0)
              .map((group) => (
                <div data-testid={`${CommandPaletteTestId.Group}-${group.label}`} key={group.label}>
                  <div
                    className={cn(captionClass, "px-2 pt-2 pb-1")}
                    data-testid={`${CommandPaletteTestId.GroupLabel}-${group.label}`}
                  >
                    {group.label}
                  </div>
                  {group.items.map((item) => {
                    const groupIndex = groups.indexOf(group);
                    const itemIndex = group.items.indexOf(item);
                    const index = flat.findIndex(
                      (f) => f.groupIndex === groupIndex && f.itemIndex === itemIndex,
                    );
                    const active = index === activeRow;
                    return (
                      <button
                        aria-selected={active}
                        className={cn(
                          "grid min-h-9 w-full grid-cols-[22px_minmax(0,1fr)_auto_auto] items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors motion-reduce:transition-none",
                          active ? "bg-panel-2" : "",
                          focusRingInset,
                        )}
                        data-testid={`${CommandPaletteTestId.Item}-${item.id}`}
                        id={`${listboxId}-${index}`}
                        key={item.id}
                        onClick={() => select({ groupIndex, itemIndex })}
                        onPointerMove={() => setActiveIndex(index)}
                        role="option"
                        type="button"
                      >
                        <span className="grid size-[22px] place-items-center text-ink-3">
                          {item.icon ? <Icon name={item.icon} size="sm" /> : null}
                        </span>
                        <span className="min-w-0 truncate text-[13px] text-ink-2">
                          <MatchedLabel label={item.label} query={query} />
                          {item.meta ? <span className="text-ink-3"> · {item.meta}</span> : null}
                        </span>
                        <span className="text-right text-[11.5px] text-ink-3">{item.kind}</span>
                        <span className="flex gap-1">
                          {item.shortcut?.map((key) => (
                            <Kbd key={key}>{key}</Kbd>
                          ))}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
          )}
        </div>

        <div
          className="flex gap-4 border-t border-line px-3.5 py-2"
          data-testid={CommandPaletteTestId.Footer}
        >
          <span className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            {hintLabels.select}
          </span>
          <span className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
            <Kbd>↵</Kbd>
            {hintLabels.open}
          </span>
          <span className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
            <Kbd>esc</Kbd>
            {hintLabels.close}
          </span>
        </div>
      </div>
    </div>
  );
}
