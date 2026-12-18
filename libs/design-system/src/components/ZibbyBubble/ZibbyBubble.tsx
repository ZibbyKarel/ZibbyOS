"use client";
import type { KeyboardEvent, MouseEvent, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";

export enum ZibbyBubbleTestId {
  Root = "zibby-bubble-root",
  Avatar = "zibby-bubble-avatar",
  Content = "zibby-bubble-content",
  Caret = "zibby-bubble-caret",
  Attachments = "zibby-bubble-attachments",
  Meta = "zibby-bubble-meta",
  Cards = "zibby-bubble-cards",
  Actions = "zibby-bubble-actions",
  ToolAxis = "zibby-bubble-tool-axis",
}

export type ZibbyBubbleAuthor = "me" | "zibby";

export interface ZibbyBubbleProps {
  /** Who spoke. `me` = right-aligned bubble, `zibby` = left avatar + free text. */
  author: ZibbyBubbleAuthor;
  /** The message body (plain text for `me`; rendered markdown / text for `zibby`). */
  children?: ReactNode;
  /** `me` only: attachment chips rendered inside the bubble under the text (right-aligned). */
  attachments?: ReactNode;
  /** `me` only: small line under the text, e.g. mic icon + "přepis · 17:33". */
  meta?: ReactNode;
  /** `me` only: makes the whole bubble a button ("click to correct and resend"). */
  onEdit?: () => void;
  /** Accessible name of the edit button. Default `"Edit and resend"`. */
  editLabel?: string;
  /** `me` only: not sent yet (waiting behind the running turn) — dashed border; put its label and actions in `meta`. */
  pending?: boolean;
  /** `zibby` only: optional 28 px avatar slot; omitted = no avatar column (text starts at the left edge). */
  avatar?: ReactNode;
  /** `zibby` only: show the blinking amber caret after the content. */
  streaming?: boolean;
  /** `zibby` only: inline widgets / cards rendered under the text, 10 px apart. */
  cards?: ReactNode;
  /** `zibby` only: quiet action row (speak aloud, create task…), revealed on hover / focus-within, always on touch. */
  actions?: ReactNode;
  "data-testid"?: string;
  ref?: Ref<HTMLDivElement>;
}

const wrapText = "min-w-0 [overflow-wrap:anywhere] select-text";

/**
 * One message of the Zibby thread (`.zm.me` / `.zm.z` of `design/zibby/zibby.css`).
 * Selectable text, long words / code wrap instead of overflowing.
 */
export function ZibbyBubble({
  author,
  children,
  attachments,
  meta,
  onEdit,
  editLabel = "Edit and resend",
  pending = false,
  avatar,
  streaming = false,
  cards,
  actions,
  "data-testid": testId = ZibbyBubbleTestId.Root,
  ref,
}: ZibbyBubbleProps) {
  if (author === "me") {
    const onClick = onEdit
      ? (e: MouseEvent<HTMLDivElement>) => {
          // Selecting text inside the bubble must not count as "edit".
          if (e.defaultPrevented || window.getSelection()?.toString()) return;
          onEdit();
        }
      : undefined;
    const onKeyDown = onEdit
      ? (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onEdit();
          }
        }
      : undefined;
    return (
      <div
        aria-label={onEdit ? editLabel : undefined}
        className={cn(
          "zibby-me-bubble self-end max-w-[76%] flex flex-col items-end gap-1 text-ink",
          wrapText,
          onEdit && `cursor-pointer ${focusRing}`,
        )}
        data-author="me"
        data-pending={pending || undefined}
        data-testid={testId}
        onClick={onClick}
        onKeyDown={onKeyDown}
        ref={ref}
        role={onEdit ? "button" : undefined}
        tabIndex={onEdit ? 0 : undefined}
      >
        <div
          className={cn(
            "px-[14px] py-[9px] rounded-[16px_16px_4px_16px] bg-panel-2 border border-line-2",
            "text-[14.5px] leading-[1.5] whitespace-pre-wrap",
            pending && "border-dashed border-ink-3",
            onEdit && "hover:border-ink-3",
          )}
          data-testid={ZibbyBubbleTestId.Content}
        >
          {children}
          {attachments ? (
            <div
              className="mt-[6px] flex flex-wrap justify-end gap-[6px] whitespace-normal"
              data-testid={ZibbyBubbleTestId.Attachments}
            >
              {attachments}
            </div>
          ) : null}
        </div>
        {meta ? (
          <div
            className="flex items-center justify-end gap-1.5 text-[11px] text-ink-3"
            data-testid={ZibbyBubbleTestId.Meta}
          >
            {meta}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      aria-busy={streaming || undefined}
      className={cn(
        "group/zm self-start grid gap-3 max-w-[90%]",
        avatar ? "grid-cols-[28px_minmax(0,1fr)]" : "grid-cols-[minmax(0,1fr)]",
        cards ? "w-[90%]" : undefined,
      )}
      data-author="zibby"
      data-testid={testId}
      ref={ref}
    >
      {avatar ? (
        <div className="h-7 w-7" data-testid={ZibbyBubbleTestId.Avatar}>
          {avatar}
        </div>
      ) : null}
      <div className="min-w-0">
        <div
          className={cn("pt-[3px] text-[15px] leading-[1.62] text-ink text-pretty", wrapText)}
          data-testid={ZibbyBubbleTestId.Content}
        >
          {children}
          {streaming ? (
            <span
              aria-hidden="true"
              className="ml-[3px] inline-block h-[17px] w-0.5 bg-accent align-[-3px] animate-[zb-caret_1s_step-end_infinite]"
              data-testid={ZibbyBubbleTestId.Caret}
            />
          ) : null}
        </div>
        {cards ? (
          <div className="mt-[10px] flex flex-col gap-[10px]" data-testid={ZibbyBubbleTestId.Cards}>
            {cards}
          </div>
        ) : null}
        {actions ? (
          <div
            className={cn(
              "mt-1.5 -ml-1.5 flex flex-wrap items-center gap-0.5 transition-opacity",
              "opacity-0 group-hover/zm:opacity-100 group-focus-within/zm:opacity-100",
              "[@media(hover:none)]:opacity-100",
            )}
            data-testid={ZibbyBubbleTestId.Actions}
          >
            {actions}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface ZibbyToolAxisProps {
  /** The `ZibbyToolRow`s of one reply, in order. */
  children?: ReactNode;
  "data-testid"?: string;
}

/** The 1 px left axis the tool calls of one reply hang on (`.tools` of the chat-overlay v2 mock). */
export function ZibbyToolAxis({
  children,
  "data-testid": testId = ZibbyBubbleTestId.ToolAxis,
}: ZibbyToolAxisProps) {
  return (
    <div
      className="ml-[3px] flex flex-col gap-0.5 border-l border-line-2 pl-[14px]"
      data-testid={testId}
    >
      {children}
    </div>
  );
}

export interface ZibbyToolRowProps {
  /** The status dot (pass a `StatusDot`). */
  dot: ReactNode;
  name: string;
  /** Truncated one-liner after the name. */
  summary?: string;
  /** Right-aligned duration, e.g. "1.2s". */
  duration?: string;
  /** The call is still running: the name shimmers (motion-safe only). */
  live?: boolean;
  "data-testid"?: string;
}

/** One 24 px mono tool row (`.tl`): dot, name, summary, duration. */
export function ZibbyToolRow({
  dot,
  name,
  summary,
  duration,
  live = false,
  "data-testid": testId,
}: ZibbyToolRowProps) {
  return (
    <div
      className="grid h-6 grid-cols-[8px_minmax(0,auto)_minmax(0,1fr)_auto] items-center gap-[10px] font-mono text-[12px] leading-none text-ink-3"
      data-live={live ? "true" : undefined}
      data-testid={testId}
    >
      <span className="flex items-center">{dot}</span>
      <span className={cn("truncate text-ink-2", live && "motion-safe:animate-pulse")}>{name}</span>
      <span className="truncate">{summary}</span>
      {duration ? <span>{duration}</span> : null}
    </div>
  );
}
