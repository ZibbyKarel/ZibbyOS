import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";

export enum ZibbyFooterTestId {
  Root = "zibby-footer-root",
  Start = "zibby-footer-start",
  End = "zibby-footer-end",
  ToggleTrack = "zibby-footer-toggle-track",
}

export interface ZibbyFooterProps {
  /** Items at the start of the row (mode switch, mute toggle …). */
  start?: ReactNode;
  /** Items pushed to the far end (shortcut hints …). */
  end?: ReactNode;
  "data-testid"?: string;
  ref?: Ref<HTMLDivElement>;
}

/** The wrapping row of small muted items under the composer (`.zft`). */
export function ZibbyFooter({
  start,
  end,
  "data-testid": testId = ZibbyFooterTestId.Root,
  ref,
}: ZibbyFooterProps) {
  return (
    <div
      className="flex flex-wrap items-center gap-3 px-1 text-[11.5px] text-ink-3"
      data-testid={testId}
      ref={ref}
    >
      {start ? (
        <span className="contents" data-testid={ZibbyFooterTestId.Start}>
          {start}
        </span>
      ) : null}
      <span aria-hidden="true" className="flex-1" />
      {end ? (
        <span className="contents" data-testid={ZibbyFooterTestId.End}>
          {end}
        </span>
      ) : null}
    </div>
  );
}

export interface ZibbyFooterToggleProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "className" | "type"
> {
  /** Visual state of the mini switch (done-green track when on). */
  on: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** The footer's voice toggle (`.tg`): a 24×14 mini switch + label. Pass `aria-pressed` yourself. */
export function ZibbyFooterToggle({
  on,
  children,
  disabled,
  ref,
  ...rest
}: ZibbyFooterToggleProps) {
  return (
    <button
      {...rest}
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 border-none bg-transparent p-0 text-[11.5px] text-ink-3",
        "enabled:hover:text-ink disabled:cursor-not-allowed disabled:opacity-50",
        focusRing,
      )}
      disabled={disabled}
      ref={ref}
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          "relative h-3.5 w-6 flex-none rounded-[9px]",
          on ? "bg-state-done" : "bg-raised",
        )}
        data-testid={ZibbyFooterTestId.ToggleTrack}
      >
        <span
          className={cn(
            "absolute top-0.5 size-2.5 rounded-full bg-white transition-[left] motion-reduce:transition-none",
            on ? "left-3" : "left-0.5",
          )}
        />
      </span>
      {children}
    </button>
  );
}
