import type { ReactNode } from "react";
import { cn } from "../../utils/cn";
import { focusRingInset } from "../../utils/focus";

export enum TimelineRowTestId {
  Root = "timeline-row-root",
  Icon = "timeline-row-icon",
  Title = "timeline-row-title",
  Flag = "timeline-row-flag",
  Schedule = "timeline-row-schedule",
  Countdown = "timeline-row-countdown",
}

export interface TimelineRowProps {
  /** Left glyph (system / user icon, a live dot). */
  icon: ReactNode;
  title: ReactNode;
  /** Muted text after the title (the trigger of a running run). */
  hint?: ReactNode;
  /** Rose failure note after the title ("selhala před 3 h"); the diamond glyph is added here. */
  failed?: ReactNode;
  /** Mono schedule column; hidden in narrow widgets. */
  schedule?: ReactNode;
  /** Mono right column (countdown, elapsed). */
  countdown?: ReactNode;
  rowKey?: string;
  selected?: boolean;
  onClick?: () => void;
  /** Hover / focus intent — the widget highlights this row's diamonds on the axis. */
  onActive?: (active: boolean) => void;
}

/** One automation line under the timeline: icon, name (+ failure note), schedule, countdown. */
export function TimelineRow({
  icon,
  title,
  hint,
  failed,
  schedule,
  countdown,
  rowKey,
  selected = false,
  onClick,
  onActive,
}: TimelineRowProps) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      aria-pressed={onClick ? selected : undefined}
      className={cn(
        "@container flex w-full items-center gap-[10px] rounded-[8px] px-[10px] py-[6px] text-left text-[12.5px]",
        onClick &&
          cn(
            "cursor-pointer appearance-none hover:bg-ink/[0.035] focus-visible:bg-ink/[0.035]",
            focusRingInset,
          ),
        selected && "ring-2 ring-inset ring-accent",
      )}
      data-rk={rowKey}
      data-testid={TimelineRowTestId.Root}
      onBlur={onActive ? () => onActive(false) : undefined}
      onClick={onClick}
      onFocus={onActive ? () => onActive(true) : undefined}
      onMouseEnter={onActive ? () => onActive(true) : undefined}
      onMouseLeave={onActive ? () => onActive(false) : undefined}
      type={onClick ? "button" : undefined}
    >
      <span
        className="grid w-[20px] flex-none place-items-center text-ink-3"
        data-testid={TimelineRowTestId.Icon}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate" data-testid={TimelineRowTestId.Title}>
        {title}
        {hint ? <small className="ml-[6px] text-[11.5px] text-ink-3">{hint}</small> : null}
        {failed ? (
          <span
            className="ml-[8px] inline-flex items-center gap-[4px] text-[11.5px] text-state-err"
            data-testid={TimelineRowTestId.Flag}
          >
            <span aria-hidden>◆</span>
            {failed}
          </span>
        ) : null}
      </span>
      {schedule ? (
        <span
          className="whitespace-nowrap font-mono text-[11px] text-ink-3 @max-[520px]:hidden"
          data-testid={TimelineRowTestId.Schedule}
        >
          {schedule}
        </span>
      ) : null}
      {countdown ? (
        <span
          className="whitespace-nowrap font-mono text-[11.5px] text-ink-2"
          data-testid={TimelineRowTestId.Countdown}
        >
          {countdown}
        </span>
      ) : null}
    </Tag>
  );
}
