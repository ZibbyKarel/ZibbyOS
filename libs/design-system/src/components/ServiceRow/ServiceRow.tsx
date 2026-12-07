import type { ReactNode } from "react";
import { cn } from "../../utils/cn";
import { focusRingInset } from "../../utils/focus";

export enum ServiceRowTestId {
  Root = "service-row-root",
  Open = "service-row-open",
  Name = "service-row-name",
  Status = "service-row-status",
  Action = "service-row-action",
  Health = "service-health-strip",
  HealthSegment = "service-health-segment",
}

export interface HealthStripProps {
  /** One segment per service: `true` = healthy (emerald), `false` = needs attention (amber). */
  segments: readonly boolean[];
  /** Text alternative, e.g. "5 connected, 1 disconnected". */
  label: string;
}

/** A 6px segmented health strip — one segment per item, readable as one image. */
export function HealthStrip({ segments, label }: HealthStripProps) {
  return (
    <div
      aria-label={label}
      className="mb-[10px] mt-[4px] flex h-[6px] gap-[2px]"
      data-testid={ServiceRowTestId.Health}
      role="img"
    >
      {segments.map((ok, i) => (
        <i
          className={cn(
            "flex-1 rounded-[2px]",
            ok ? "bg-[color-mix(in_srgb,var(--color-state-done)_55%,transparent)]" : "bg-warn",
          )}
          data-ok={ok}
          data-testid={ServiceRowTestId.HealthSegment}
          key={i}
        />
      ))}
    </div>
  );
}

export interface ServiceRowProps {
  /** 28px logo square content (icon / monogram). */
  logo: ReactNode;
  name: string;
  /** Status line under the name (dot or alert icon + text). */
  status?: ReactNode;
  /** Needs attention: the status line turns amber. */
  attention?: boolean;
  /** Trailing control — a real button, a sibling of the open area. */
  action?: ReactNode;
  rowKey?: string;
  onClick?: () => void;
}

/** One service row: logo square, bold name over a status line, optional trailing action; hairline-separated. */
export function ServiceRow({
  logo,
  name,
  status,
  attention = false,
  action,
  rowKey,
  onClick,
}: ServiceRowProps) {
  const body = (
    <>
      <span className="grid size-[28px] flex-none place-items-center rounded-[8px] bg-panel-2 text-[11px] font-semibold text-ink">
        {logo}
      </span>
      <span className="min-w-0">
        <span
          className="block truncate text-[12.5px] font-medium text-ink"
          data-testid={ServiceRowTestId.Name}
        >
          {name}
        </span>
        <span
          className={cn(
            "flex items-center gap-[6px] text-[11.5px]",
            attention ? "text-accent-fg" : "text-ink-3",
          )}
          data-testid={ServiceRowTestId.Status}
        >
          {status}
        </span>
      </span>
    </>
  );
  const open =
    "grid min-w-0 grid-cols-[28px_minmax(0,1fr)] items-center gap-[10px] py-[8px] text-left";
  return (
    <div
      className="flex items-center gap-[10px] border-t border-solid border-line first:border-t-0"
      data-attention={attention || undefined}
      data-rk={rowKey}
      data-testid={ServiceRowTestId.Root}
    >
      {onClick ? (
        <button
          className={cn(open, "flex-1 cursor-pointer appearance-none", focusRingInset)}
          data-testid={ServiceRowTestId.Open}
          onClick={onClick}
          type="button"
        >
          {body}
        </button>
      ) : (
        <div className={cn(open, "flex-1")}>{body}</div>
      )}
      {action ? (
        <span className="flex flex-none items-center" data-testid={ServiceRowTestId.Action}>
          {action}
        </span>
      ) : null}
    </div>
  );
}
