import { cn } from "../../utils/cn";

export enum TimelineAxisTestId {
  Root = "timeline-axis-root",
  Now = "timeline-axis-now",
  Tick = "timeline-axis-tick",
  Night = "timeline-axis-night",
  Marker = "timeline-axis-marker",
}

export interface TimelinePoint {
  /** Position on the axis, 0 (now) … 1 (end of the window). */
  at: number;
  label: string;
  /** Marker only: drawn rose (e.g. the automation failed recently). */
  error?: boolean;
  /** Marker only: `system` = filled, `user` = hollow (default), `running` = violet. */
  kind?: "system" | "user" | "running";
  /** Marker only: owner id — matches `highlight`. */
  id?: string;
}

export interface TimelineAxisProps {
  /** Accessible summary of the axis (it is one image to assistive tech). */
  label: string;
  /** Clock labels under the axis. */
  ticks?: TimelinePoint[];
  /** Diamonds — the starts; `label` is their tooltip. */
  markers?: TimelinePoint[];
  /** Clock time written above the "now" line. */
  nowLabel?: string;
  /** Night band (e.g. 00–06) as axis fractions. */
  night?: { from: number; to: number };
  /** Marker `id` to emphasise; every other marker dims. */
  highlight?: string | null;
}

const pct = (at: number) => `${Math.min(1, Math.max(0, at)) * 100}%`;

/** Timeline species: a 24 h axis from "now" (amber line + time) with a night band, ticks and diamond starts. */
export function TimelineAxis({
  label,
  ticks = [],
  markers = [],
  nowLabel,
  night,
  highlight,
}: TimelineAxisProps) {
  const diamond = (m: TimelinePoint, i: number) => (
    <span
      className={cn(
        "absolute top-[21px] size-[10px] -translate-x-1/2 rotate-45 rounded-[2px] border-[1.5px] border-solid transition-[transform,opacity] duration-150",
        m.error
          ? "border-[var(--color-state-err)] bg-[var(--color-state-err)]"
          : m.kind === "running"
            ? "border-[var(--color-state-work)] bg-[var(--color-state-work)]"
            : m.kind === "system"
              ? "border-ink-2 bg-ink-2"
              : "border-ink-2 bg-raised",
        highlight != null && (m.id === highlight ? "scale-[1.45] !border-ink" : "opacity-30"),
      )}
      data-error={m.error || undefined}
      data-kind={m.kind ?? "user"}
      data-testid={TimelineAxisTestId.Marker}
      key={i}
      style={{ left: pct(m.at) }}
      title={m.label}
    />
  );
  return (
    <div
      aria-label={label}
      className="relative mx-[12px] mb-[4px] mt-[2px] h-[62px]"
      data-testid={TimelineAxisTestId.Root}
      role="img"
    >
      {night ? (
        <span
          className="absolute top-[14px] h-[24px] rounded-[4px] bg-ink/[0.03]"
          data-testid={TimelineAxisTestId.Night}
          style={{ left: pct(night.from), width: pct(night.to - night.from) }}
        />
      ) : null}
      <span className="absolute inset-x-0 top-[26px] h-px bg-line-2" />
      <span
        className="absolute left-0 top-[14px] h-[24px] w-px bg-accent"
        data-testid={TimelineAxisTestId.Now}
      />
      {nowLabel ? (
        <span className="absolute left-0 top-[-1px] font-mono text-[10.5px] text-accent-fg">
          {nowLabel}
        </span>
      ) : null}
      {ticks.map((t) => (
        <span key={t.label}>
          <span
            className="absolute top-[22px] h-[9px] w-px bg-line-2"
            style={{ left: pct(t.at) }}
          />
          <span
            className="absolute top-[42px] -translate-x-1/2 font-mono text-[10.5px] text-ink-3"
            data-testid={TimelineAxisTestId.Tick}
            style={{ left: pct(t.at) }}
          >
            {t.label}
          </span>
        </span>
      ))}
      {markers.map(diamond)}
    </div>
  );
}
