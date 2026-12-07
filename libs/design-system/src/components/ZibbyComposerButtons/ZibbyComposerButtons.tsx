import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { Icon } from "../Icon/Icon";
import { Kbd } from "../Kbd/Kbd";

export enum ZibbyComposerButtonsTestId {
  Send = "zibby-send-button",
  Stop = "zibby-stop-button",
  StopKbd = "zibby-stop-button-kbd",
}

export interface ZibbySendButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "className" | "children" | "aria-label" | "type"
> {
  /** Accessible name — the button has no visible text. */
  label: string;
  ref?: Ref<HTMLButtonElement>;
}

/** The composer send button (`.send`): 34 px, accent fill; disabled = raised + ink-3. */
export function ZibbySendButton({ label, disabled, ref, ...rest }: ZibbySendButtonProps) {
  return (
    <button
      data-testid={ZibbyComposerButtonsTestId.Send}
      {...rest}
      aria-label={label}
      className={cn(
        "grid h-[34px] w-[34px] flex-none cursor-pointer place-items-center rounded-[11px] border-none p-0",
        "disabled:cursor-not-allowed",
        disabled ? "bg-raised text-ink-3" : "bg-accent text-accent-contrast hover:brightness-110",
        focusRing,
      )}
      disabled={disabled}
      ref={ref}
      type="button"
    >
      <Icon name="arrow" size="md" />
    </button>
  );
}

export interface ZibbyStopButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "className" | "children" | "aria-label" | "type"
> {
  /** Accessible name. */
  label: string;
  /** Visible text. */
  children: ReactNode;
  /** Optional shortcut hint shown after the text (pass `"Esc"` only if it really stops). */
  kbd?: string;
  ref?: Ref<HTMLButtonElement>;
}

/** The composer stop button (`.stop`): 34 px, error-tone outline, icon + text (+ kbd). */
export function ZibbyStopButton({ label, children, kbd, ref, ...rest }: ZibbyStopButtonProps) {
  return (
    <button
      data-testid={ZibbyComposerButtonsTestId.Stop}
      {...rest}
      aria-label={label}
      className={cn(
        "inline-flex h-[34px] cursor-pointer items-center gap-[7px] rounded-[11px] bg-transparent pr-3 pl-2.5",
        "border border-state-err/45 text-[12.5px] font-medium text-state-err hover:bg-state-err/10",
        focusRing,
      )}
      ref={ref}
      type="button"
    >
      <Icon name="stop" size="sm" />
      {children}
      {kbd ? (
        <span data-testid={ZibbyComposerButtonsTestId.StopKbd}>
          <Kbd>{kbd}</Kbd>
        </span>
      ) : null}
    </button>
  );
}
