"use client";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { StateTone } from "../../stateTone";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { StatusDot } from "../StatusDot/StatusDot";

export enum ZibbyPresenceTestId {
  Root = "zibby-presence-root",
  Title = "zibby-presence-title",
  TitleInput = "zibby-presence-title-input",
  Line = "zibby-presence-line",
  Elapsed = "zibby-presence-elapsed",
  Subtitle = "zibby-presence-subtitle",
}

export interface ZibbyPresenceProps {
  /** Conversation title. */
  title: string;
  /** Commit a new title (trimmed, non-empty, changed). Absent makes the title read-only. */
  onRename?: (next: string) => void;
  /** Controlled rename mode — lets a menu item start editing. Omit for internal state. */
  renaming?: boolean;
  onRenamingChange?: (renaming: boolean) => void;
  /** Tooltip of the title button. */
  renameHint?: string;
  /** Accessible name of the inline title input. */
  titleInputLabel?: string;
  /** State of the line: the dot and the line's colour. */
  tone: StateTone;
  /** The dot breathes (working / blocked only, see `StatusDot`). */
  live?: boolean;
  /** State label ("Thinking…"). */
  status: ReactNode;
  /** Ticking time (`2:14`) after the label; hidden from assistive tech so it isn't announced. */
  elapsed?: ReactNode;
  /** Muted slot right of the title (e.g. a copyable session id). */
  subtitle?: ReactNode;
}

const toneText: Record<StateTone, string> = {
  working: "text-state-work",
  thinking: "text-state-think",
  blocked: "text-state-block",
  error: "text-state-err",
  done: "text-state-done",
  idle: "text-ink-2",
};

const titleText = "max-w-[440px] truncate font-sans text-[14px] font-semibold tracking-[-0.01em]";

interface TitleInputProps {
  initial: string;
  label: string;
  onCommit: (next: string) => void;
  onCancel: () => void;
}

function TitleInput({ initial, label, onCommit, onCancel }: TitleInputProps) {
  const [draft, setDraft] = useState(initial);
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
    if (commit && next !== "" && next !== initial) onCommit(next);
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
    <input
      aria-label={label}
      className={cn(
        titleText,
        "h-6 w-[320px] rounded-md border border-ink-3 bg-panel px-1.5 text-ink",
        "outline-none focus-visible:ring-2 focus-visible:ring-accent",
      )}
      data-testid={ZibbyPresenceTestId.TitleInput}
      onBlur={() => finish(true)}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={onKeyDown}
      ref={ref}
      value={draft}
    />
  );
}

/**
 * The overlay header's presence (`.pres-t`): the conversation title (click to rename inline) over
 * the state line — a tone dot, the state label and, while a turn runs, the elapsed time.
 */
export function ZibbyPresence({
  title,
  onRename,
  renaming,
  onRenamingChange,
  renameHint = "Rename",
  titleInputLabel = "Conversation title",
  tone,
  live = false,
  status,
  elapsed,
  subtitle,
}: ZibbyPresenceProps) {
  const [innerRenaming, setInnerRenaming] = useState(false);
  const isRenaming = (renaming ?? innerRenaming) && onRename != null;
  const setRenaming = (next: boolean) => {
    if (renaming === undefined) setInnerRenaming(next);
    onRenamingChange?.(next);
  };

  return (
    <div className="flex min-w-0 flex-col gap-px" data-testid={ZibbyPresenceTestId.Root}>
      <div className="flex min-w-0 items-baseline gap-2">
        {isRenaming ? (
          <TitleInput
            initial={title}
            label={titleInputLabel}
            onCancel={() => setRenaming(false)}
            onCommit={(next) => {
              onRename?.(next);
              setRenaming(false);
            }}
          />
        ) : onRename ? (
          <button
            className={cn(
              titleText,
              "cursor-pointer self-start rounded-md border-none bg-transparent p-0 text-left text-ink",
              "decoration-ink-3 decoration-dotted underline-offset-4 hover:underline",
              focusRing,
            )}
            data-testid={ZibbyPresenceTestId.Title}
            onClick={() => setRenaming(true)}
            title={renameHint}
            type="button"
          >
            {title}
          </button>
        ) : (
          <span className={cn(titleText, "text-ink")} data-testid={ZibbyPresenceTestId.Title}>
            {title}
          </span>
        )}
        {subtitle != null && (
          <span
            className="shrink-0 font-mono text-[11px] text-ink-3"
            data-testid={ZibbyPresenceTestId.Subtitle}
          >
            {subtitle}
          </span>
        )}
      </div>
      <span
        className={cn("flex min-w-0 items-center gap-[7px] text-[12px]", toneText[tone])}
        data-testid={ZibbyPresenceTestId.Line}
      >
        <StatusDot pulse={live} size="75" tone={tone} />
        <span className="truncate">{status}</span>
        {elapsed != null && (
          <span
            aria-hidden="true"
            className="shrink-0 font-mono text-ink-3"
            data-testid={ZibbyPresenceTestId.Elapsed}
          >
            · {elapsed}
          </span>
        )}
      </span>
    </div>
  );
}
