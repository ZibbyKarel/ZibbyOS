import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { Sparkline } from "../Sparkline/Sparkline";

export interface MetricStripItem {
  label: string;
  /** A string / number, or a node for composed values (icon + text, coloured parts, a link). */
  value: ReactNode;
  /** Small suffix after the value, e.g. "%" or "/ $50". */
  unit?: string;
  /** Small mono note under the label (a delta, a trend, an id). */
  hint?: string;
  /** Trend series drawn as a neutral sparkline under the label. */
  trend?: number[];
  /** An action on the value's row (e.g. a small button acting on this metric). */
  action?: ReactNode;
  /** Stable id: the item's test id becomes `metric-strip-item-<id>` instead of its index. */
  id?: string;
}

export enum MetricStripTestId {
  Root = "metric-strip-root",
  /** Each item is suffixed with its `id` or index, e.g. `metric-strip-item-0`. */
  Item = "metric-strip-item",
  Label = "metric-strip-label",
  ValueRow = "metric-strip-value-row",
  Value = "metric-strip-value",
  Unit = "metric-strip-unit",
  Hint = "metric-strip-hint",
  Trend = "metric-strip-trend",
  Action = "metric-strip-action",
}

/** `hero` 42/300 (department, project, agent headers) · `compact` 22/300 (sheets, run header). */
export type MetricStripSize = "hero" | "compact";

export interface MetricStripProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  items: MetricStripItem[];
  size?: MetricStripSize;
  ref?: Ref<HTMLDivElement>;
}

const valueClass: Record<MetricStripSize, string> = {
  hero: "text-[42px] leading-[1.05]",
  compact: "text-[22px] leading-[1.2]",
};

const unitClass: Record<MetricStripSize, string> = {
  hero: "text-[14px]",
  compact: "text-[12px]",
};

/**
 * The one metric row: a light number (tabular nums, optional small unit), the label in
 * sentence case under it, an optional mono note or neutral trend. No frame, cells or
 * dividers. In a narrow container (a phone, a sheet) the row wraps into two columns.
 */
export function MetricStrip({ items, size = "compact", ref, ...rest }: MetricStripProps) {
  return (
    <div className="@container">
      <div
        className="grid grid-cols-2 gap-x-6 gap-y-3 @min-[520px]:flex @min-[520px]:flex-wrap @min-[520px]:gap-x-8"
        data-testid={MetricStripTestId.Root}
        ref={ref}
        {...rest}
      >
        {items.map((item, i) => (
          <div
            className="flex min-w-0 flex-col gap-[2px]"
            data-testid={`${MetricStripTestId.Item}-${item.id ?? i}`}
            key={item.id ?? i}
          >
            <div
              className="flex min-w-0 flex-wrap items-baseline gap-[6px]"
              data-testid={MetricStripTestId.ValueRow}
            >
              <div
                className={cn(
                  "flex min-w-0 items-baseline gap-[6px] truncate font-light tracking-[-0.03em] whitespace-nowrap text-ink tabular-nums",
                  valueClass[size],
                )}
                data-testid={MetricStripTestId.Value}
              >
                {item.value}
                {item.unit && (
                  <small
                    className={cn("tracking-normal text-ink-3", unitClass[size])}
                    data-testid={MetricStripTestId.Unit}
                  >
                    {item.unit}
                  </small>
                )}
              </div>
              {item.action ? (
                <div className="flex flex-wrap gap-1" data-testid={MetricStripTestId.Action}>
                  {item.action}
                </div>
              ) : null}
            </div>
            <span className="text-[12px] text-ink-3" data-testid={MetricStripTestId.Label}>
              {item.label}
            </span>
            {item.hint && (
              <span
                className="font-mono text-[11px] text-ink-3"
                data-testid={MetricStripTestId.Hint}
              >
                {item.hint}
              </span>
            )}
            {item.trend && item.trend.length > 1 && (
              <div className="mt-[4px] max-w-[160px]" data-testid={MetricStripTestId.Trend}>
                <Sparkline data={item.trend} tone="neutral" />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
