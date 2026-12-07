import type { ReactNode } from "react";
import { cn } from "../../utils/cn";

export enum UsageBlockTestId {
  Box = "usage-block-box",
  Gauges = "usage-block-gauges",
  Gauge = "usage-block-gauge",
  Forecast = "usage-block-forecast",
  Table = "usage-block-table",
}

/** Tinted box that holds the AI usage gauges and the model table. */
export function UsageBox({ children }: { children: ReactNode }) {
  return (
    <div className="@container mx-[12px] mt-[10px] mb-[4px]" data-testid={UsageBlockTestId.Box}>
      <div className="flex flex-col gap-[12px] rounded-[10px] border border-line bg-ink/[0.025] p-[12px]">
        {children}
      </div>
    </div>
  );
}

/** Two gauges side by side (stacked below 460px). */
export function UsageGauges({ children }: { children: ReactNode }) {
  return (
    <div
      className="grid grid-cols-1 gap-[12px] @[460px]:grid-cols-2"
      data-testid={UsageBlockTestId.Gauges}
    >
      {children}
    </div>
  );
}

export interface UsageGaugeProps {
  label: ReactNode;
  /** 0–100. */
  pct: number;
  /** Amber from 85 %, rose at 100 %. */
  tone?: "ok" | "hot" | "bad";
  /** "Runs out in …" — only when the data supports a forecast. */
  forecast?: ReactNode;
  /** "Resets in …". */
  reset?: ReactNode;
}

const STROKE = {
  ok: "var(--color-ink-2)",
  hot: "var(--color-accent)",
  bad: "var(--color-state-err)",
};
const BOX = 42;
const W = 4;
const R = (BOX - W) / 2;
const C = 2 * Math.PI * R;

/** A 42px ring with the percentage inside, the label and the forecast / reset lines beside it. */
export function UsageGauge({ label, pct, tone = "ok", forecast, reset }: UsageGaugeProps) {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <div className="flex items-center gap-[10px]" data-testid={UsageBlockTestId.Gauge}>
      <span
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={p}
        className="relative inline-flex size-[42px] shrink-0 items-center justify-center"
        role="progressbar"
      >
        <svg height={BOX} viewBox={`0 0 ${BOX} ${BOX}`} width={BOX}>
          <circle
            className="text-ink/10"
            cx={BOX / 2}
            cy={BOX / 2}
            fill="none"
            r={R}
            stroke="currentColor"
            strokeWidth={W}
          />
          <circle
            cx={BOX / 2}
            cy={BOX / 2}
            fill="none"
            r={R}
            stroke={STROKE[tone]}
            strokeDasharray={C}
            strokeDashoffset={C * (1 - p / 100)}
            strokeLinecap="round"
            strokeWidth={W}
            transform={`rotate(-90 ${BOX / 2} ${BOX / 2})`}
          />
        </svg>
        <span
          className={cn(
            "absolute inset-0 grid place-items-center font-mono text-[10px] font-medium tabular-nums",
            tone === "hot"
              ? "text-accent-fg"
              : tone === "bad"
                ? "text-[color:var(--color-state-err)]"
                : "text-ink-2",
          )}
        >
          {`${p} %`}
        </span>
      </span>
      <span className="min-w-0">
        <b className="block text-[12.5px] font-medium text-ink">{label}</b>
        {forecast ? (
          <span
            className="block text-[11.5px] text-accent-fg"
            data-testid={UsageBlockTestId.Forecast}
          >
            {forecast}
          </span>
        ) : null}
        {reset ? <span className="block text-[11.5px] text-ink-3">{reset}</span> : null}
      </span>
    </div>
  );
}

/** Three-column table (model · usage · cost); rows share the columns via subgrid. */
export function UsageTable({ children }: { children: ReactNode }) {
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-[12px] gap-y-[4px] border-t border-line pt-[10px] text-[12px] text-ink-2"
      data-testid={UsageBlockTestId.Table}
    >
      {children}
    </div>
  );
}

/** One row of a `UsageTable`; wraps its three cells. */
export function UsageTableRow({
  children,
  ...rest
}: {
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <div className="col-span-3 grid grid-cols-subgrid items-baseline" {...rest}>
      {children}
    </div>
  );
}
