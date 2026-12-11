import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../utils/cn";
import { Pressable } from "../Pressable/Pressable";
import { StatusDot } from "../StatusDot/StatusDot";

export type AlertSeverity = "info" | "ok" | "warn" | "error";

export enum AlertTestId {
  Root = "alert-root",
  Dot = "alert-dot",
  Title = "alert-title",
  Actions = "alert-actions",
  CloseButton = "alert-close-button",
}

export interface AlertProps extends Omit<HTMLAttributes<HTMLDivElement>, "title" | "className"> {
  severity?: AlertSeverity;
  title?: ReactNode;
  /** Buttons on the right; on a phone they wrap under the text. */
  actions?: ReactNode;
  onClose?: () => void;
  children?: ReactNode;
}

// The state banner (Bridge `.park`/`.sug`): an opaque surface with 8 % of the state
// colour and a 30 % state hairline, a round state dot, a bold ink title and ink-2 text.
// Opaque (mixed into the panel), so it reads the same over toasts and overlays.
const severityClasses: Record<AlertSeverity, string> = {
  info: "bg-[color-mix(in_srgb,var(--color-state-think)_8%,var(--color-panel))] border-state-think/30",
  ok: "bg-[color-mix(in_srgb,var(--color-ok)_8%,var(--color-panel))] border-ok/30",
  warn: "bg-[color-mix(in_srgb,var(--color-warn)_8%,var(--color-panel))] border-warn/30",
  error: "bg-[color-mix(in_srgb,var(--color-bad)_8%,var(--color-panel))] border-bad/30",
};

const dotTone = { info: "thinking", ok: "done", warn: "blocked", error: "error" } as const;

/** Severities that interrupt/warn get the assertive `alert` role; informational
 *  ones get the polite `status` role — screen readers announce `alert` content
 *  immediately, which would be noisy for routine info/ok messages. */
const roleBySeverity: Record<AlertSeverity, "alert" | "status"> = {
  info: "status",
  ok: "status",
  warn: "alert",
  error: "alert",
};

export function Alert({
  severity = "info",
  title,
  actions,
  onClose,
  children,
  ...rest
}: AlertProps) {
  return (
    <div
      data-testid={AlertTestId.Root}
      {...rest}
      className={cn(
        "flex flex-wrap items-start gap-x-3 gap-y-2 rounded-[10px] border px-3 py-2.5 text-ink-2",
        severityClasses[severity],
      )}
      role={roleBySeverity[severity]}
    >
      <span className="mt-[6px] flex" data-testid={AlertTestId.Dot}>
        <StatusDot tone={dotTone[severity]} />
      </span>
      <div className="min-w-[min(100%,14rem)] flex-1 text-[12.5px] leading-relaxed">
        {title && (
          <div className="mb-0.5 font-semibold text-ink" data-testid={AlertTestId.Title}>
            {title}
          </div>
        )}
        {children}
      </div>
      {actions && (
        <div
          className="flex flex-wrap items-center gap-2 max-sm:basis-full max-sm:pl-5"
          data-testid={AlertTestId.Actions}
        >
          {actions}
        </div>
      )}
      {onClose && (
        <Pressable aria-label="Dismiss" data-testid={AlertTestId.CloseButton} onClick={onClose}>
          ✕
        </Pressable>
      )}
    </div>
  );
}
