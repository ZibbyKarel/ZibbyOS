import type { Ref } from "react";
import { cn } from "../../utils/cn";

export enum ZibbyToastTestId {
  Root = "zibby-toast-root",
  Message = "zibby-toast-message",
  Action = "zibby-toast-action",
}

export interface ZibbyToastProps {
  message: string;
  /** Label of the trailing action (the 5-second "Undo"). Absent hides the button. */
  actionLabel?: string;
  onAction?: () => void;
  ref?: Ref<HTMLDivElement>;
}

/**
 * The inverted ink pill that confirms an overlay action (`.ztoast`). Presentational only:
 * the app owns the auto-dismiss timer and the overlay owns the position.
 */
export function ZibbyToast({ message, actionLabel, onAction, ref }: ZibbyToastProps) {
  const hasAction = actionLabel != null && actionLabel !== "";
  return (
    <div
      className={cn(
        "inline-flex h-10 items-center gap-3 whitespace-nowrap rounded-[12px] bg-ink text-[13px] text-on-ink",
        "shadow-[var(--shadow-pop)] animate-fade-in motion-reduce:animate-none",
        hasAction ? "pr-1.5 pl-3.5" : "px-3.5",
      )}
      data-testid={ZibbyToastTestId.Root}
      ref={ref}
      role="status"
    >
      <span data-testid={ZibbyToastTestId.Message}>{message}</span>
      {hasAction && (
        <button
          className={cn(
            "h-7 cursor-pointer rounded-lg border-none px-2.5 font-sans text-[13px] font-semibold text-on-ink",
            "bg-on-ink/15 transition-colors hover:bg-on-ink/25 motion-reduce:transition-none",
            "outline-none focus-visible:ring-2 focus-visible:ring-accent",
          )}
          data-testid={ZibbyToastTestId.Action}
          onClick={onAction}
          type="button"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
