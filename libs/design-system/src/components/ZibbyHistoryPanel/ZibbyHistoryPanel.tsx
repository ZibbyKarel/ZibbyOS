"use client";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { cn } from "../../utils/cn";
import { focusRingInset } from "../../utils/focus";
import type { StateTone } from "../../stateTone";
import { Icon } from "../Icon/Icon";
import { StatusDot } from "../StatusDot/StatusDot";
import { ZibbyIconButton } from "../ZibbyIconButton/ZibbyIconButton";

export enum ZibbyHistoryPanelTestId {
  Root = "zibby-history-panel-root",
  Header = "zibby-history-panel-header",
  Title = "zibby-history-panel-title",
  Count = "zibby-history-panel-count",
  CloseButton = "zibby-history-panel-close-button",
  NewButton = "zibby-history-panel-new-button",
  Search = "zibby-history-panel-search",
  SearchInput = "zibby-history-panel-search-input",
  SearchClear = "zibby-history-panel-search-clear",
  List = "zibby-history-panel-list",
  /** Suffixed with the group index. */
  Group = "zibby-history-panel-group",
  /** Suffixed with the conversation id — the row wrapper. */
  Row = "zibby-history-panel-row",
  /** Suffixed with the conversation id — the open button. */
  RowButton = "zibby-history-panel-row-button",
  RowTitle = "zibby-history-panel-row-title",
  RowTime = "zibby-history-panel-row-time",
  RowSnippet = "zibby-history-panel-row-snippet",
  /** Suffixed with the conversation id — status icon + label (+ meta). */
  RowStatus = "zibby-history-panel-row-status",
  /** Suffixed with the conversation id — elapsed time of the running turn. */
  RowElapsed = "zibby-history-panel-row-elapsed",
  /** Suffixed with the conversation id — the Stop button of a running row. */
  RowStop = "zibby-history-panel-row-stop",
  RenameButton = "zibby-history-panel-rename-button",
  DeleteButton = "zibby-history-panel-delete-button",
  RenameInput = "zibby-history-panel-rename-input",
  Mark = "zibby-history-panel-mark",
  Empty = "zibby-history-panel-empty",
  Footer = "zibby-history-panel-footer",
  /** The collapsed 56 px strip. */
  Strip = "zibby-history-panel-strip",
  StripExpand = "zibby-history-panel-strip-expand",
  StripNew = "zibby-history-panel-strip-new",
  StripSearch = "zibby-history-panel-strip-search",
  /** Suffixed with the conversation id — the monogram button. */
  StripItem = "zibby-history-panel-strip-item",
}

export type ZibbyHistoryItemStatus = "running" | "waiting" | "done" | "error";

export interface ZibbyHistoryItemData {
  id: string;
  title: string;
  /** Pre-formatted time label ("14:32", "yesterday", "now"). */
  time: string;
  /** Last / matching message excerpt, one ellipsised line. */
  snippet?: string;
  /** The conversation currently open (`aria-current`). */
  active?: boolean;
  /** Work-session status; conveyed by icon + colour AND `statusLabel` text. */
  status?: ZibbyHistoryItemStatus;
  /** Localised status text ("Running", "Waiting for you", …). */
  statusLabel?: string;
  /** Pre-formatted elapsed time of the running turn ("3:12"); shown only while running. */
  elapsed?: string;
  /** Project / scope name shown next to the status. */
  meta?: string;
  /** The delete affordance is shown disabled (e.g. a running session must be stopped first). */
  deleteBlocked?: boolean;
}

export interface ZibbyHistoryGroup {
  label: string;
  items: ZibbyHistoryItemData[];
}

export interface ZibbyHistoryPanelProps {
  title?: string;
  /** Conversation count next to the title (mono). */
  count?: number | string;
  closeLabel?: string;
  /** Render the collapsed 56 px strip (monograms) instead of the full list. */
  collapsed?: boolean;
  /** Expand the column back; also used by the strip's search button. */
  onExpand?: () => void;
  expandLabel?: string;
  onClose?: () => void;
  newLabel?: string;
  onNew?: () => void;
  searchLabel?: string;
  searchPlaceholder?: string;
  clearSearchLabel?: string;
  query: string;
  onQueryChange: (query: string) => void;
  groups: ZibbyHistoryGroup[];
  /** Shown when there are no items at all (e.g. "Nothing found for “x”"). */
  emptyLabel?: string;
  onOpen: (id: string) => void;
  onRename?: (id: string, next: string) => void;
  onDelete?: (id: string) => void;
  /** Stop the running turn of a row; the Stop button shows only on `running` rows. */
  onStop?: (id: string) => void;
  stopLabel?: (title: string) => string;
  /** Id of the row in rename mode. Controlled with `onRenamingIdChange`; omit for internal state. */
  renamingId?: string | null;
  onRenamingIdChange?: (id: string | null) => void;
  renameLabel?: (title: string) => string;
  deleteLabel?: (title: string) => string;
  /** Accessible name / tooltip of the disabled delete button of a `deleteBlocked` row. */
  deleteBlockedLabel?: (title: string) => string;
  renameInputLabel?: string;
  /** Footer slot (hints). */
  footer?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

const markClass = "rounded-[3px] bg-accent/[0.18] px-px text-accent-fg dark:bg-accent/[0.12]";

const statusText: Record<ZibbyHistoryItemStatus, string> = {
  running: "text-run",
  waiting: "text-warn",
  done: "text-ok",
  error: "text-bad",
};

const statusEdge: Record<ZibbyHistoryItemStatus, string> = {
  running: "before:bg-run",
  waiting: "before:bg-warn",
  done: "before:bg-ok",
  error: "before:bg-bad",
};

const statusDotTone: Record<ZibbyHistoryItemStatus, StateTone> = {
  running: "working",
  waiting: "blocked",
  done: "done",
  error: "error",
};

/** Two-letter monogram: first letters of the first two words, letters only (no `@`, `#`, …). */
function monogram(title: string): string {
  const words = title.split(/\s+/).map((w) => w.replace(/[^\p{L}]/gu, ""));
  const picked = words.filter(Boolean).slice(0, 2);
  const out =
    picked.length === 1 ? (picked[0] ?? "").slice(0, 2) : picked.map((w) => w[0]).join("");
  return out.toUpperCase();
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          // Odd split segments are the captured matches.
          <mark className={markClass} data-testid={ZibbyHistoryPanelTestId.Mark} key={i}>
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

interface RenameRowProps {
  item: ZibbyHistoryItemData;
  label: string;
  onCommit: (next: string) => void;
  onCancel: () => void;
}

function RenameRow({ item, label, onCommit, onCancel }: RenameRowProps) {
  const [draft, setDraft] = useState(item.title);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = draft.trim();
    if (commit && next !== "" && next !== item.title) onCommit(next);
    else onCancel();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  };
  return (
    <div
      className="mb-px rounded-[10px] bg-panel-2 shadow-[inset_0_0_0_1px_var(--color-line-2)]"
      data-testid={`${ZibbyHistoryPanelTestId.Row}-${item.id}`}
    >
      <input
        aria-label={label}
        className={cn(
          "h-[38px] w-full rounded-[10px] border border-ink-3 bg-bg px-[10px] font-sans text-[13.5px] text-ink",
          "outline-none focus-visible:ring-2 focus-visible:ring-accent",
        )}
        data-testid={`${ZibbyHistoryPanelTestId.RenameInput}-${item.id}`}
        onBlur={() => finish(true)}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        ref={ref}
        value={draft}
      />
    </div>
  );
}

/**
 * The inside of the overlay's history panel (`.zh`): header with count, "new" button, search,
 * grouped conversation list with highlight, rename and delete, and a footer slot. A vertical flex
 * column that fills its parent; the shell (width, surface, slide) belongs to the overlay.
 */
export function ZibbyHistoryPanel({
  title = "Conversations",
  count,
  closeLabel = "Close history",
  collapsed = false,
  onExpand,
  expandLabel = "Expand history",
  onClose,
  newLabel = "New conversation",
  onNew,
  searchLabel = "Search conversations",
  searchPlaceholder = "Search conversations…",
  clearSearchLabel = "Clear search",
  query,
  onQueryChange,
  groups,
  emptyLabel = "Nothing found",
  onOpen,
  onRename,
  onDelete,
  onStop,
  stopLabel = (t) => `Stop “${t}”`,
  renamingId,
  onRenamingIdChange,
  renameLabel = (t) => `Rename “${t}”`,
  deleteLabel = (t) => `Delete “${t}”`,
  deleteBlockedLabel = (t) => `Stop “${t}” before deleting`,
  renameInputLabel = "New conversation name",
  footer,
  ref,
}: ZibbyHistoryPanelProps) {
  const [innerRenaming, setInnerRenaming] = useState<string | null>(null);
  const currentRenaming = renamingId === undefined ? innerRenaming : renamingId;
  const setRenaming = (id: string | null) => {
    if (renamingId === undefined) setInnerRenaming(id);
    onRenamingIdChange?.(id);
  };
  const listRef = useRef<HTMLDivElement>(null);
  const idBase = useId();
  const visible = groups.filter((g) => g.items.length > 0);

  const rowButtons = () =>
    Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("[data-zibby-row]") ?? []);

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key)) return;
    const target = e.target;
    if (!(target instanceof HTMLElement) || !target.hasAttribute("data-zibby-row")) return;
    const rows = rowButtons();
    const i = rows.indexOf(target as HTMLButtonElement);
    const next =
      e.key === "ArrowDown"
        ? rows[Math.min(i + 1, rows.length - 1)]
        : e.key === "ArrowUp"
          ? rows[Math.max(i - 1, 0)]
          : e.key === "Home"
            ? rows[0]
            : rows[rows.length - 1];
    e.preventDefault();
    next?.focus();
  };

  if (collapsed) {
    const stripBtn =
      "grid h-[34px] w-[34px] cursor-pointer place-items-center rounded-[10px] border-none bg-transparent text-ink-2 hover:bg-panel-2";
    return (
      <div
        className="flex h-full min-h-0 w-full flex-col items-center gap-[6px] overflow-y-auto bg-panel py-3 font-sans text-ink"
        data-testid={ZibbyHistoryPanelTestId.Strip}
        ref={ref}
      >
        {onExpand && (
          <ZibbyIconButton
            data-testid={ZibbyHistoryPanelTestId.StripExpand}
            icon="chevron"
            label={expandLabel}
            onClick={onExpand}
          />
        )}
        {onNew && (
          <ZibbyIconButton
            data-testid={ZibbyHistoryPanelTestId.StripNew}
            icon="plus"
            label={newLabel}
            onClick={onNew}
          />
        )}
        {onExpand && (
          <ZibbyIconButton
            data-testid={ZibbyHistoryPanelTestId.StripSearch}
            icon="search"
            label={searchLabel}
            onClick={onExpand}
          />
        )}
        <span aria-hidden="true" className="my-1 h-px w-6 bg-line-2" />
        {visible
          .flatMap((g) => g.items)
          .map((item) => (
            <button
              aria-current={item.active ? "true" : undefined}
              aria-label={item.title}
              className={cn(
                stripBtn,
                "relative font-mono text-[11px] font-semibold",
                focusRingInset,
                item.active && "bg-panel-2 text-ink shadow-[inset_0_0_0_1px_var(--color-line-2)]",
              )}
              data-testid={`${ZibbyHistoryPanelTestId.StripItem}-${item.id}`}
              key={item.id}
              onClick={() => onOpen(item.id)}
              title={item.title}
              type="button"
            >
              {monogram(item.title)}
              {item.status != null && (
                <span className="absolute top-[5px] right-[5px] rounded-full shadow-[0_0_0_2px_var(--color-panel)]">
                  <StatusDot size="75" tone={statusDotTone[item.status]} />
                </span>
              )}
            </button>
          ))}
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col font-sans text-ink"
      data-testid={ZibbyHistoryPanelTestId.Root}
      ref={ref}
    >
      <div
        className="flex items-center gap-2 pt-[14px] pr-[10px] pb-[10px] pl-4"
        data-testid={ZibbyHistoryPanelTestId.Header}
      >
        <h2
          className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
          data-testid={ZibbyHistoryPanelTestId.Title}
        >
          {title}
        </h2>
        {count != null && (
          <span
            className="font-mono text-[12px] text-ink-3"
            data-testid={ZibbyHistoryPanelTestId.Count}
          >
            {count}
          </span>
        )}
        <span className="flex-1" />
        {onClose && (
          <ZibbyIconButton
            mirror
            data-testid={ZibbyHistoryPanelTestId.CloseButton}
            icon="chevron"
            label={closeLabel}
            onClick={onClose}
          />
        )}
      </div>

      {onNew && (
        <button
          className={cn(
            "mx-3 mb-2 flex h-[34px] w-[calc(100%-24px)] cursor-pointer items-center gap-2 rounded-[10px] border border-line-2 bg-panel-2 px-[10px]",
            "text-left font-sans text-[13px] font-medium text-ink hover:border-ink-3",
            focusRingInset,
          )}
          data-testid={ZibbyHistoryPanelTestId.NewButton}
          onClick={onNew}
          type="button"
        >
          <Icon name="plus" size="sm" />
          {newLabel}
        </button>
      )}

      <label
        className={cn(
          "mx-3 mb-[6px] flex h-8 items-center gap-2 rounded-[10px] border border-line bg-transparent",
          "py-0 pr-1 pl-[10px] text-ink-3 focus-within:border-ink-3",
        )}
        data-testid={ZibbyHistoryPanelTestId.Search}
      >
        <Icon name="search" size="sm" />
        <input
          aria-label={searchLabel}
          className="min-w-0 flex-1 border-none bg-transparent font-sans text-[13px] text-ink outline-none placeholder:text-ink-3"
          data-testid={ZibbyHistoryPanelTestId.SearchInput}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              rowButtons()[0]?.focus();
            }
          }}
          placeholder={searchPlaceholder}
          type="text"
          value={query}
        />
        {query !== "" && (
          <ZibbyIconButton
            data-testid={ZibbyHistoryPanelTestId.SearchClear}
            icon="x"
            label={clearSearchLabel}
            onClick={() => onQueryChange("")}
            size="xs"
          />
        )}
      </label>

      <div
        className="flex min-h-0 flex-1 flex-col gap-[3px] overflow-y-auto px-2 py-1"
        data-testid={ZibbyHistoryPanelTestId.List}
        onKeyDown={onListKeyDown}
        ref={listRef}
      >
        {visible.length === 0 ? (
          <div
            className="px-[10px] py-6 text-center text-[13px] text-ink-3"
            data-testid={ZibbyHistoryPanelTestId.Empty}
          >
            {emptyLabel}
          </div>
        ) : (
          visible.map((group, gi) => (
            <div
              aria-labelledby={`${idBase}-g${gi}`}
              data-testid={`${ZibbyHistoryPanelTestId.Group}-${gi}`}
              key={group.label}
              role="group"
            >
              <div
                className="px-3 pt-[18px] pb-[6px] text-[10.5px] font-semibold uppercase tracking-[0.08em] text-ink-3"
                id={`${idBase}-g${gi}`}
              >
                {group.label}
              </div>
              {group.items.map((item) =>
                currentRenaming === item.id ? (
                  <RenameRow
                    item={item}
                    key={item.id}
                    label={renameInputLabel}
                    onCancel={() => setRenaming(null)}
                    onCommit={(next) => {
                      onRename?.(item.id, next);
                      setRenaming(null);
                    }}
                  />
                ) : (
                  <div
                    className={cn(
                      "group relative rounded-[10px] hover:bg-panel-2",
                      item.active &&
                        cn(
                          "bg-panel-2 shadow-[inset_0_0_0_1px_var(--color-line-2)]",
                          "before:absolute before:top-[11px] before:bottom-[11px] before:-left-2 before:w-[2px] before:rounded-[2px] before:content-['']",
                          item.status ? statusEdge[item.status] : "before:bg-ink-3",
                        ),
                    )}
                    data-testid={`${ZibbyHistoryPanelTestId.Row}-${item.id}`}
                    key={item.id}
                  >
                    <button
                      aria-current={item.active ? "true" : undefined}
                      className={cn(
                        "grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-[5px] leading-[1.35]",
                        "rounded-[10px] border-none bg-transparent px-3 py-[10px] text-left font-sans",
                        focusRingInset,
                      )}
                      data-testid={`${ZibbyHistoryPanelTestId.RowButton}-${item.id}`}
                      data-zibby-row=""
                      onClick={() => onOpen(item.id)}
                      onDoubleClick={onRename ? () => setRenaming(item.id) : undefined}
                      type="button"
                    >
                      <span
                        className={cn(
                          "truncate whitespace-nowrap text-[13.5px]",
                          item.status === "done" ? "text-ink-2" : "text-ink",
                        )}
                        data-testid={`${ZibbyHistoryPanelTestId.RowTitle}-${item.id}`}
                      >
                        <Highlighted query={query} text={item.title} />
                      </span>
                      <span
                        className={cn(
                          "pt-[2px] font-mono text-[11px] text-ink-3",
                          // The hover actions sit over it; hide it so nothing peeks out.
                          (onRename || onDelete) &&
                            "group-focus-within:opacity-0 group-hover:opacity-0",
                        )}
                        data-testid={`${ZibbyHistoryPanelTestId.RowTime}-${item.id}`}
                      >
                        {item.time}
                      </span>
                      {item.status != null && item.status !== "done" && (
                        <span
                          className={cn(
                            "col-span-full flex min-w-0 items-center gap-[6px] text-[11.5px]",
                            statusText[item.status],
                          )}
                          data-status={item.status}
                          data-testid={`${ZibbyHistoryPanelTestId.RowStatus}-${item.id}`}
                        >
                          <StatusDot size="75" tone={statusDotTone[item.status]} />
                          <span className="truncate">{item.statusLabel}</span>
                          {item.meta != null && item.meta !== "" && (
                            <span className="truncate text-ink-3">· {item.meta}</span>
                          )}
                          {item.status === "running" && item.elapsed != null && (
                            <span
                              className="ml-auto pr-6 font-mono text-ink-3"
                              data-testid={`${ZibbyHistoryPanelTestId.RowElapsed}-${item.id}`}
                            >
                              {item.elapsed}
                            </span>
                          )}
                        </span>
                      )}
                      {item.snippet != null && item.snippet !== "" && (
                        <span
                          className="col-span-full truncate text-[12px] text-ink-3"
                          data-testid={`${ZibbyHistoryPanelTestId.RowSnippet}-${item.id}`}
                        >
                          <Highlighted query={query} text={item.snippet} />
                        </span>
                      )}
                    </button>
                    {onStop && item.status === "running" && (
                      <span className="absolute right-[6px] bottom-[6px]">
                        <ZibbyIconButton
                          data-testid={`${ZibbyHistoryPanelTestId.RowStop}-${item.id}`}
                          icon="stop"
                          label={stopLabel(item.title)}
                          onClick={() => onStop(item.id)}
                          size="sm"
                        />
                      </span>
                    )}
                    {(onRename || onDelete) && (
                      <span
                        className={cn(
                          "absolute top-[6px] right-[6px] flex gap-[2px] rounded-lg bg-panel-2 opacity-0",
                          "transition-opacity duration-100 motion-reduce:transition-none",
                          "group-hover:opacity-100 group-focus-within:opacity-100",
                        )}
                      >
                        {onRename && (
                          <ZibbyIconButton
                            data-testid={`${ZibbyHistoryPanelTestId.RenameButton}-${item.id}`}
                            icon="pen"
                            label={renameLabel(item.title)}
                            onClick={() => setRenaming(item.id)}
                            size="sm"
                          />
                        )}
                        {onDelete && (
                          <ZibbyIconButton
                            data-testid={`${ZibbyHistoryPanelTestId.DeleteButton}-${item.id}`}
                            disabled={item.deleteBlocked}
                            icon="trash"
                            label={
                              item.deleteBlocked
                                ? deleteBlockedLabel(item.title)
                                : deleteLabel(item.title)
                            }
                            onClick={() => onDelete(item.id)}
                            size="sm"
                            title={item.deleteBlocked ? deleteBlockedLabel(item.title) : undefined}
                          />
                        )}
                      </span>
                    )}
                  </div>
                ),
              )}
            </div>
          ))
        )}
      </div>

      {footer != null && (
        <div
          className="flex flex-wrap items-center gap-x-[10px] gap-y-[6px] border-t border-line px-4 pt-[10px] pb-3 text-[11.5px] text-ink-3"
          data-testid={ZibbyHistoryPanelTestId.Footer}
        >
          {footer}
        </div>
      )}
    </div>
  );
}
