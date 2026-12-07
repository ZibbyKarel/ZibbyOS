import type { ReactNode } from "react";
import type { StateTone } from "../../stateTone";
import { cn } from "../../utils/cn";
import { focusRingInset } from "../../utils/focus";

export enum StatusRailTestId {
  Root = "status-rail-root",
  Item = "status-rail-item",
  Dot = "status-rail-dot",
  Title = "status-rail-title",
  Sub = "status-rail-sub",
  Time = "status-rail-time",
  Now = "status-rail-now",
  NowAside = "status-rail-now-aside",
  Park = "status-rail-park",
  ParkWhy = "status-rail-park-why",
  ParkActions = "status-rail-park-actions",
  /** The hover / focus-within controls that take the place of an item's time. */
  ItemActions = "status-rail-item-actions",
}

/** Fill per state (spec "Stav → tón"): violet working, sky thinking, amber blocked, rose, emerald, hollow idle. */
const DOT: Record<StateTone, string> = {
  working: "bg-[var(--color-state-work)] animate-zb-live motion-reduce:animate-none",
  thinking: "bg-[var(--color-state-think)] animate-zb-live motion-reduce:animate-none",
  blocked:
    "bg-[var(--color-state-block)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-state-block)_18%,transparent)]",
  error: "bg-[var(--color-state-err)]",
  done: "bg-[var(--color-state-done)]",
  idle: "border-[1.5px] border-solid border-[var(--color-state-idle)] bg-transparent",
};

export interface StateDotProps {
  tone: StateTone;
  /** `sm` 7px (tiles), `md` 8px (rails). Default `md`. */
  size?: "sm" | "md";
  /** Accessible name — without it the dot is decorative. */
  label?: string;
}

/** A round state dot: pulsing violet = running, hollow grey = idle / queued. `motion-reduce` stops the pulse. */
export function StateDot({ tone, size = "md", label }: StateDotProps) {
  return (
    <span
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn(
        "box-border inline-block flex-none rounded-full",
        size === "sm" ? "size-[7px]" : "size-[8px]",
        DOT[tone],
      )}
      data-state={tone}
      data-testid={StatusRailTestId.Dot}
      role={label ? "img" : undefined}
      title={label}
    />
  );
}

export interface StatusRailProps {
  children?: ReactNode;
}

/**
 * The vertical axis: one hairline runs through every section it wraps (items, "now" line, park
 * blocks, section labels); each item's node sits on it and cuts it with a ring of the frame's bg.
 */
export function StatusRail({ children }: StatusRailProps) {
  return (
    <div
      className="relative pb-[6px] pl-[34px] pr-[10px] before:absolute before:bottom-[14px] before:left-[21px] before:top-[8px] before:w-px before:bg-line-2 before:content-['']"
      data-testid={StatusRailTestId.Root}
    >
      {children}
    </div>
  );
}

/** A state dot placed on the rail axis (left of the content column), with a ring that cuts the axis. */
function RailNode({ top, children }: { top: string; children: ReactNode }) {
  return (
    <span
      className={cn(
        "absolute -left-[17px] z-[1] inline-flex rounded-full shadow-[0_0_0_4px_var(--color-t1-under)]",
        top,
      )}
    >
      {children}
    </span>
  );
}

export interface StatusRailItemProps {
  tone: StateTone;
  /** Accessible name of the state dot. */
  toneLabel?: string;
  title: ReactNode;
  /** Second line (kind, step), meta voice. */
  sub?: ReactNode;
  /** Right column, mono (age, clock time). */
  time?: ReactNode;
  /** Quieter title (finished rows). */
  dim?: boolean;
  /** A live run as a bordered card (state chip, step line, `children` as the progress row). */
  card?: boolean;
  /** Rose word before the title of a failed row (colour is never the only signal). */
  tag?: ReactNode;
  /** Extra content under the sub line (e.g. a progress bar). */
  children?: ReactNode;
  /** Unique row key (`data-rk`) — keyboard navigation and the sheet anchor use it. */
  rowKey?: string;
  selected?: boolean;
  onClick?: () => void;
  /** Controls that replace `time` while the row is hovered or has keyboard focus. Rendered as a
   *  sibling of the row button (never nested in it), so clicking them doesn't trigger `onClick`. */
  actions?: ReactNode;
}

/** One rail entry: node on the axis, title + sub, mono time. A button when clickable. */
export function StatusRailItem({
  tone,
  toneLabel,
  title,
  sub,
  time,
  dim = false,
  card = false,
  tag,
  children,
  rowKey,
  selected = false,
  onClick,
  actions,
}: StatusRailItemProps) {
  const Tag = onClick ? "button" : "div";
  const row = (
    <Tag
      aria-pressed={onClick ? selected : undefined}
      className={cn(
        "relative w-full text-left",
        card
          ? "mb-[8px] flex flex-col rounded-[9px] border border-solid border-line bg-ink/[0.025] px-[12px] pb-[12px] pt-[11px]"
          : "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-[10px] rounded-[6px] py-[5px] text-[12.5px]",
        onClick &&
          cn("cursor-pointer appearance-none", !card && "hover:bg-ink/[0.03]", focusRingInset),
        selected && "ring-2 ring-inset ring-accent",
      )}
      data-rk={rowKey}
      data-testid={StatusRailTestId.Item}
      onClick={onClick}
      type={onClick ? "button" : undefined}
    >
      <RailNode top={card ? "top-[15px]" : "top-[11px]"}>
        <StateDot label={toneLabel} tone={tone} />
      </RailNode>
      <span className="flex min-w-0 flex-col">
        <span
          className={cn(
            "block min-w-0 truncate text-[13px]",
            card && "pr-[60px] font-medium",
            dim ? "text-ink-2" : "text-ink",
          )}
          data-testid={StatusRailTestId.Title}
        >
          {tag ? (
            <span className="float-right ml-[8px] text-[11px] text-state-err">{tag}</span>
          ) : null}
          {title}
        </span>
        {card && toneLabel ? (
          <span className="mt-[2px] flex min-w-0 items-center gap-[6px] text-[12px] text-ink-2">
            <span className="inline-flex h-[18px] flex-none items-center rounded-full border border-solid border-line-2 px-[7px] text-[11px]">
              {toneLabel}
            </span>
            {sub ? (
              <span className="min-w-0 truncate" data-testid={StatusRailTestId.Sub}>
                {sub}
              </span>
            ) : null}
          </span>
        ) : sub ? (
          <span
            className="block truncate text-[11.5px] text-ink-3"
            data-testid={StatusRailTestId.Sub}
          >
            {sub}
          </span>
        ) : null}
        {children ? (
          <span className="mt-[9px] grid grid-cols-[minmax(0,1fr)_auto] items-center gap-[10px] text-[11.5px] text-ink-3">
            {children}
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          "whitespace-nowrap pt-[2px] font-mono text-mono tabular-nums text-ink-3",
          card && "absolute right-[12px] top-[11px]",
          actions && "group-focus-within/item:invisible group-hover/item:invisible",
        )}
        data-testid={StatusRailTestId.Time}
      >
        {time}
      </span>
    </Tag>
  );
  if (!actions) return row;
  return (
    <div className="group/item relative">
      {row}
      <span
        className={cn(
          "absolute flex items-center gap-[1px] opacity-0 transition-opacity duration-150 group-focus-within/item:opacity-100 group-hover/item:opacity-100",
          card ? "right-[6px] top-[6px]" : "right-[4px] top-[1px]",
        )}
        data-testid={StatusRailTestId.ItemActions}
      >
        {actions}
      </span>
    </div>
  );
}

export interface StatusRailNowProps {
  /** The one-line "now" state (e.g. "Nothing running") — omit when `children` carry the rows. */
  label?: ReactNode;
  /** Tone of the line's dot. Default `idle`. */
  tone?: StateTone;
  /** Right-aligned mono note ("next in 11 min"). */
  aside?: ReactNode;
  /** The running rows. */
  children?: ReactNode;
}

/** The "Now" block at the top of a status rail: the running cards or one idle line on the axis. */
export function StatusRailNow({ label, tone = "idle", aside, children }: StatusRailNowProps) {
  return (
    <div className="flex flex-col" data-testid={StatusRailTestId.Now}>
      {label ? (
        <span className="relative flex items-center gap-[8px] py-[5px] text-[12.5px] text-ink-2">
          <RailNode top="top-[11px]">
            <StateDot tone={tone} />
          </RailNode>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {aside ? (
            <span
              className="whitespace-nowrap font-mono text-mono text-ink-3"
              data-testid={StatusRailTestId.NowAside}
            >
              {aside}
            </span>
          ) : null}
        </span>
      ) : null}
      {children}
    </div>
  );
}

export interface StatusRailParkProps {
  title: ReactNode;
  /** Kind / step line under the title. */
  sub?: ReactNode;
  /** Why it waits for the operator. */
  why?: ReactNode;
  time?: ReactNode;
  /** Inline actions — siblings of the clickable head, never inside it. */
  actions?: ReactNode;
  /** Accessible name of the amber dot. */
  toneLabel?: string;
  rowKey?: string;
  selected?: boolean;
  onClick?: () => void;
}

/** A parked / waiting-for-you run: an amber action block (title, why, actions) with its node on the axis. */
export function StatusRailPark({
  title,
  sub,
  why,
  time,
  actions,
  toneLabel,
  rowKey,
  selected = false,
  onClick,
}: StatusRailParkProps) {
  const Tag = onClick ? "button" : "div";
  return (
    <div
      className={cn(
        "relative mb-[8px] rounded-[9px] border border-solid border-[color-mix(in_srgb,var(--color-accent)_22%,transparent)] bg-[color-mix(in_srgb,var(--color-accent)_7%,transparent)]",
        selected && "ring-2 ring-accent",
      )}
      data-testid={StatusRailTestId.Park}
    >
      <Tag
        aria-pressed={onClick ? selected : undefined}
        className={cn(
          "flex w-full flex-col rounded-[9px] px-[12px] pb-[2px] pt-[11px] text-left",
          onClick && cn("cursor-pointer appearance-none", focusRingInset),
        )}
        data-rk={rowKey}
        data-testid={StatusRailTestId.Item}
        onClick={onClick}
        type={onClick ? "button" : undefined}
      >
        <RailNode top="top-[15px]">
          <StateDot label={toneLabel} tone="blocked" />
        </RailNode>
        <span className="flex min-w-0 items-baseline gap-[8px] text-[13px] font-medium text-ink">
          <span className="min-w-0 flex-1 truncate" data-testid={StatusRailTestId.Title}>
            {title}
          </span>
          {time ? (
            <span
              className="whitespace-nowrap font-mono text-mono font-normal text-ink-3"
              data-testid={StatusRailTestId.Time}
            >
              {time}
            </span>
          ) : null}
        </span>
        {sub ? (
          <span
            className="block truncate text-[11.5px] text-ink-3"
            data-testid={StatusRailTestId.Sub}
          >
            {sub}
          </span>
        ) : null}
        {why ? (
          <span
            className="mt-[5px] block text-[12.5px] text-ink-2 [text-wrap:pretty]"
            data-testid={StatusRailTestId.ParkWhy}
          >
            {why}
          </span>
        ) : null}
      </Tag>
      {actions ? (
        <div
          className="flex flex-wrap gap-[6px] px-[12px] pb-[11px] pt-[10px]"
          data-testid={StatusRailTestId.ParkActions}
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
}
