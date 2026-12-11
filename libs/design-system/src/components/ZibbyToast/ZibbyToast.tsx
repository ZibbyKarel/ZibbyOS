import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { Icon } from "../Icon/Icon";
import { StatusDot } from "../StatusDot/StatusDot";

export enum ZibbyToastTestId {
  Root = "zibby-toast-root",
  Message = "zibby-toast-message",
  Action = "zibby-toast-action",
  Close = "zibby-toast-close",
  Timer = "zibby-toast-timer",
}

/** `plain` = the overlay pill without a dot; `ok` / `info` = ink pill with an emerald / sky dot; `error` = rose-outlined sheet card (`role=alert`). */
export type ZibbyToastTone = "plain" | "ok" | "info" | "error";

export interface ZibbyToastProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "className" | "role"
> {
  message: string;
  /** Label of the trailing action (e.g. the 5-second "Undo"). Absent hides the button. */
  actionLabel?: string;
  onAction?: () => void;
  tone?: ZibbyToastTone;
  /** Extra nodes after the message (error card only), e.g. a mono "detail" link. */
  extra?: ReactNode;
  /** Shows a close icon button with this accessible name. */
  closeLabel?: string;
  onClose?: () => void;
  /** Draws the 2px time line that empties over this many ms (pauses on hover / focus). */
  durationMs?: number;
  ref?: Ref<HTMLDivElement>;
}

const actionClass = cn(
  "h-7 shrink-0 cursor-pointer rounded-lg border-none px-2.5 font-sans text-[13px] font-semibold",
  "transition-colors motion-reduce:transition-none outline-none focus-visible:ring-2 focus-visible:ring-accent",
);

const closeClass = cn(
  "grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg border-none bg-transparent",
  "outline-none focus-visible:ring-2 focus-visible:ring-accent",
);

/**
 * The app's toast (`.ztoast`). Success / info / plain: the inverted ink pill. Error: a
 * sheet-surface card with a rose outline and warn icon. Presentational only — the caller
 * owns the timer and the position.
 */
export function ZibbyToast({
  message,
  actionLabel,
  onAction,
  tone = "plain",
  extra,
  closeLabel,
  onClose,
  durationMs,
  ref,
  ...rest
}: ZibbyToastProps) {
  const hasAction = actionLabel != null && actionLabel !== "";
  const isError = tone === "error";
  const close =
    onClose && closeLabel ? (
      <button
        aria-label={closeLabel}
        className={cn(
          closeClass,
          isError ? "text-ink-3 hover:text-ink" : "text-on-ink/70 hover:text-on-ink",
        )}
        data-testid={ZibbyToastTestId.Close}
        onClick={onClose}
        type="button"
      >
        <Icon name="x" size="sm" />
      </button>
    ) : null;
  const timer = durationMs ? (
    <span
      aria-hidden
      className={cn(
        "absolute inset-x-0 bottom-0 h-[2px] origin-left animate-[toast-time_linear_forwards]",
        "group-hover:[animation-play-state:paused] group-focus-within:[animation-play-state:paused] motion-reduce:hidden",
        isError ? "bg-bad/40" : "bg-on-ink/30",
      )}
      data-testid={ZibbyToastTestId.Timer}
      style={{ animationDuration: `${durationMs}ms` }}
    />
  ) : null;

  if (isError) {
    return (
      <div
        className={cn(
          "group relative flex w-[420px] max-w-[90vw] items-start gap-2.5 overflow-hidden rounded-[12px] border bg-sheet p-3 pr-2",
          "border-[color-mix(in_srgb,var(--color-bad)_40%,var(--color-line-2))] shadow-[var(--shadow-pop)]",
          "animate-fade-in motion-reduce:animate-none",
        )}
        data-testid={ZibbyToastTestId.Root}
        ref={ref}
        role="alert"
        {...rest}
      >
        <span className="mt-0.5 text-bad">
          <Icon name="warn" size="md" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <span
            className="text-[13px] font-semibold leading-[1.4] text-ink"
            data-testid={ZibbyToastTestId.Message}
          >
            {message}
          </span>
          {hasAction || extra ? (
            <div className="flex flex-wrap items-center gap-3 text-[12.5px] text-ink-2">
              {hasAction && (
                <button
                  className={cn(actionClass, "bg-ink text-on-ink hover:bg-ink/90")}
                  data-testid={ZibbyToastTestId.Action}
                  onClick={onAction}
                  type="button"
                >
                  {actionLabel}
                </button>
              )}
              {extra}
            </div>
          ) : null}
        </div>
        {close}
        {timer}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "group relative inline-flex h-10 items-center gap-3 overflow-hidden whitespace-nowrap rounded-[12px] bg-ink text-[13px] text-on-ink",
        "shadow-[var(--shadow-pop)] animate-fade-in motion-reduce:animate-none",
        hasAction || close ? "pr-1.5 pl-3.5" : "px-3.5",
      )}
      data-testid={ZibbyToastTestId.Root}
      ref={ref}
      role="status"
      {...rest}
    >
      {tone === "ok" || tone === "info" ? (
        <StatusDot tone={tone === "ok" ? "done" : "thinking"} />
      ) : null}
      <span data-testid={ZibbyToastTestId.Message}>{message}</span>
      {hasAction && (
        <button
          className={cn(actionClass, "bg-on-ink/15 text-on-ink hover:bg-on-ink/25")}
          data-testid={ZibbyToastTestId.Action}
          onClick={onAction}
          type="button"
        >
          {actionLabel}
        </button>
      )}
      {close}
      {timer}
    </div>
  );
}
