"use client";
import { type CSSProperties, type ReactNode, type Ref, useId, useState } from "react";
import type { IconName } from "../../assets/icons";
import { type StateTone, stateToneVar } from "../../stateTone";
import { cn } from "../../utils/cn";
import { focusRing, focusRingInset } from "../../utils/focus";
import { Icon } from "../Icon/Icon";
import { StatusDot } from "../StatusDot/StatusDot";
import { ZibbyIconButton } from "../ZibbyIconButton/ZibbyIconButton";

export enum ZibbySessionPanelTestId {
  Root = "zibby-session-panel-root",
  Header = "zibby-session-panel-header",
  Title = "zibby-session-panel-title",
  Summary = "zibby-session-panel-summary",
  Hide = "zibby-session-panel-hide",
  Scroll = "zibby-session-panel-scroll",
  Footer = "zibby-session-panel-footer",
  /** Suffixed with the section id. */
  Section = "zibby-session-panel-section",
  /** Suffixed with the section id. */
  SectionToggle = "zibby-session-panel-section-toggle",
  /** Suffixed with the section id. */
  SectionCount = "zibby-session-panel-section-count",
  /** Suffixed with the section id. */
  SectionBody = "zibby-session-panel-section-body",
  Group = "zibby-session-panel-group",
  GroupHeader = "zibby-session-panel-group-header",
  Row = "zibby-session-panel-row",
  RowDot = "zibby-session-panel-row-dot",
  Context = "zibby-session-panel-context",
  ContextRing = "zibby-session-panel-context-ring",
  ContextBar = "zibby-session-panel-context-bar",
  Breadcrumb = "zibby-session-panel-breadcrumb",
  BreadcrumbBack = "zibby-session-panel-breadcrumb-back",
  BreadcrumbCurrent = "zibby-session-panel-breadcrumb-current",
  BreadcrumbPosition = "zibby-session-panel-breadcrumb-position",
  BreadcrumbPrev = "zibby-session-panel-breadcrumb-prev",
  BreadcrumbNext = "zibby-session-panel-breadcrumb-next",
}

const mono = "font-mono text-[11px] font-normal text-ink-3";

export interface ZibbySessionPanelProps {
  /** Accessible name of the `aside`. */
  label?: string;
  title?: string;
  /** Mono summary next to the title ("3 agents · 4 pinned"). */
  summary?: ReactNode;
  hideLabel?: string;
  /** Omitted = no hide button. */
  onHide?: () => void;
  /** Sections (`ZibbySessionSection`). Scrolls. */
  children?: ReactNode;
  /** Pinned to the bottom (e.g. `ZibbySessionContext`). */
  footer?: ReactNode;
  ref?: Ref<HTMLElement>;
}

/**
 * The overlay's right "session" column (`.rp` in the mock): a 60 px header, scrolling
 * collapsible sections and a bottom context slot. Fills the cell it is given.
 */
export function ZibbySessionPanel({
  label = "Session",
  title = "Session",
  summary,
  hideLabel = "Hide panel",
  onHide,
  children,
  footer,
  ref,
}: ZibbySessionPanelProps) {
  return (
    <aside
      aria-label={label}
      className="flex h-full min-h-0 min-w-0 flex-col border-l border-line bg-panel font-sans text-ink"
      data-testid={ZibbySessionPanelTestId.Root}
      ref={ref}
    >
      <div
        className="flex h-[60px] shrink-0 items-center gap-2 border-b border-line pr-2.5 pl-4"
        data-testid={ZibbySessionPanelTestId.Header}
      >
        <b
          className="text-[14px] font-semibold tracking-[-0.01em]"
          data-testid={ZibbySessionPanelTestId.Title}
        >
          {title}
        </b>
        {summary != null && (
          <span
            className="truncate font-mono text-[12px] text-ink-3"
            data-testid={ZibbySessionPanelTestId.Summary}
          >
            {summary}
          </span>
        )}
        <span className="flex-1" />
        {onHide && (
          <ZibbyIconButton
            data-testid={ZibbySessionPanelTestId.Hide}
            icon="collapse"
            label={hideLabel}
            onClick={onHide}
          />
        )}
      </div>
      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto [mask-image:linear-gradient(#000_92%,transparent)] pb-4"
        data-testid={ZibbySessionPanelTestId.Scroll}
      >
        {children}
      </div>
      {footer != null && (
        <div className="shrink-0" data-testid={ZibbySessionPanelTestId.Footer}>
          {footer}
        </div>
      )}
    </aside>
  );
}

export interface ZibbySessionSectionProps {
  /** Stable id; suffixes the section's test ids. */
  id: string;
  label: string;
  /** Mono count / state next to the label ("2 running", "4"). */
  count?: ReactNode;
  /** Right-aligned keyboard hint ("⌘1–4"). */
  hint?: ReactNode;
  defaultCollapsed?: boolean;
  children?: ReactNode;
}

/** A collapsible section of the session panel (`.rp-sec` / `.rp-sh`): chevron, caps label, count. */
export function ZibbySessionSection({
  id,
  label,
  count,
  hint,
  defaultCollapsed = false,
  children,
}: ZibbySessionSectionProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const bodyId = useId();
  return (
    <section
      aria-label={label}
      className="flex flex-col gap-2 px-3 pt-1.5 pb-2.5"
      data-testid={`${ZibbySessionPanelTestId.Section}-${id}`}
    >
      <button
        aria-controls={bodyId}
        aria-expanded={!collapsed}
        className={cn(
          "flex h-[30px] w-full cursor-pointer items-center gap-[7px] rounded-md border-none bg-transparent px-1 text-left",
          "text-[11px] font-semibold tracking-[0.07em] text-ink-3 uppercase hover:text-ink-2",
          focusRing,
        )}
        data-testid={`${ZibbySessionPanelTestId.SectionToggle}-${id}`}
        onClick={() => setCollapsed((c) => !c)}
        type="button"
      >
        <span className={cn("inline-flex transition-transform", !collapsed && "rotate-90")}>
          <Icon name="chevron" size="xs" />
        </span>
        {label}
        {count != null && (
          <span
            className="font-mono text-[11px] font-medium tracking-normal normal-case"
            data-testid={`${ZibbySessionPanelTestId.SectionCount}-${id}`}
          >
            {count}
          </span>
        )}
        {hint != null && (
          <span className="ml-auto font-mono text-[10.5px] tracking-normal normal-case">
            {hint}
          </span>
        )}
      </button>
      <div
        className="flex flex-col gap-2"
        data-testid={`${ZibbySessionPanelTestId.SectionBody}-${id}`}
        hidden={collapsed}
        id={bodyId}
      >
        {children}
      </div>
    </section>
  );
}

export interface ZibbySubagentGroupProps {
  /** Glyph of the group header; omitted = no header (a lone subagent). */
  icon?: IconName;
  title?: string;
  /** Mono meta after the title ("phase 3/5"). */
  meta?: ReactNode;
  tone?: StateTone;
  /** Pulsing dot (genuinely live). */
  live?: boolean;
  /** Mono elapsed time, right. */
  elapsed?: ReactNode;
  /** `ZibbySubagentRow`s. */
  children?: ReactNode;
}

/** A bordered group of subagent rows (`.sa-g` / `.sa-p`): one workflow run and its stages. */
export function ZibbySubagentGroup({
  icon,
  title,
  meta,
  tone = "idle",
  live = false,
  elapsed,
  children,
}: ZibbySubagentGroupProps) {
  return (
    <div
      className="overflow-hidden rounded-[14px] border border-line-2 bg-background"
      data-testid={ZibbySessionPanelTestId.Group}
    >
      {title != null && (
        <div
          className="flex h-9 items-center gap-2 border-b border-line px-2.5 text-[12.5px] font-semibold"
          data-testid={ZibbySessionPanelTestId.GroupHeader}
        >
          {icon && (
            <span className="grid size-5 shrink-0 place-items-center rounded-md border border-line bg-raised text-ink-2">
              <Icon name={icon} size="xs" />
            </span>
          )}
          <span className="min-w-0 truncate">{title}</span>
          {meta != null && <span className={cn(mono, "shrink-0")}>{meta}</span>}
          <span className="flex-1" />
          <StatusDot pulse={live} size="75" tone={tone} />
          {elapsed != null && <span className={mono}>{elapsed}</span>}
        </div>
      )}
      {children}
    </div>
  );
}

export interface ZibbySubagentRowProps {
  tone: StateTone;
  live?: boolean;
  name: ReactNode;
  /** Mono meta after the name (model, "2 done", "queued"). */
  meta?: ReactNode;
  elapsed?: ReactNode;
  /** Muted second line (what it is doing). */
  sub?: ReactNode;
  /** Settled / summary row — reads muted. */
  dim?: boolean;
  /** The row currently open in the detail. */
  active?: boolean;
  /** Omitted = a static row. */
  onSelect?: () => void;
  /** Accessible name when the row is a button (else its text). */
  selectLabel?: string;
}

/** One subagent (`.sa`): dot · name + model · elapsed, optional muted second line. */
export function ZibbySubagentRow({
  tone,
  live = false,
  name,
  meta,
  elapsed,
  sub,
  dim = false,
  active = false,
  onSelect,
  selectLabel,
}: ZibbySubagentRowProps) {
  const className = cn(
    "relative grid w-full grid-cols-[12px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-[3px] border-0 bg-transparent px-2.5 py-[7px] text-left text-[12.5px] leading-[1.35]",
    "[&+&]:border-t [&+&]:border-line",
    onSelect && "cursor-pointer hover:bg-[color-mix(in_srgb,var(--color-panel-2)_60%,transparent)]",
    active && "bg-panel-2 shadow-[inset_2px_0_0_var(--zs-c)]",
    onSelect && focusRingInset,
  );
  const body = (
    <>
      <span className="grid place-items-center" data-testid={ZibbySessionPanelTestId.RowDot}>
        <StatusDot pulse={live} size="75" tone={tone} />
      </span>
      <span
        className={cn(
          "flex min-w-0 items-baseline gap-1.5 truncate whitespace-nowrap",
          dim ? "font-normal text-ink-2" : "font-medium text-ink",
        )}
      >
        <span className="truncate">{name}</span>
        {meta != null && <span className={mono}>{meta}</span>}
      </span>
      <span className={mono}>{elapsed}</span>
      {sub != null && <span className="col-[2/-1] truncate text-[11.5px] text-ink-3">{sub}</span>}
    </>
  );
  // `--zs-c` paints the active inset edge in the row's state colour.
  const style = { "--zs-c": stateToneVar[tone] } as CSSProperties;
  return onSelect ? (
    <button
      aria-current={active ? "true" : undefined}
      aria-label={selectLabel}
      className={className}
      data-testid={ZibbySessionPanelTestId.Row}
      onClick={onSelect}
      style={style}
      type="button"
    >
      {body}
    </button>
  ) : (
    <div className={className} data-testid={ZibbySessionPanelTestId.Row} style={style}>
      {body}
    </div>
  );
}

export interface ZibbySessionContextProps {
  /** Accessible name of the region. */
  label?: string;
  /** Fill 0–1; drives the ring and the bar. */
  fill: number;
  /** Leading caption ("Context"). */
  caption: ReactNode;
  /** Bold value ("128k"). */
  value: ReactNode;
  /** Mono rest ("/ 200k · 64 %"). */
  detail?: ReactNode;
  /** Amber warn style (the app decides the threshold, e.g. > 80 %). */
  warn?: boolean;
  /** Right-aligned action (e.g. a "Compact" button). */
  action?: ReactNode;
}

/** A small progress ring (`.ring`), 14 px or 18 px. */
export function ZibbyContextRing({
  fill,
  warn = false,
  large = false,
}: {
  fill: number;
  warn?: boolean;
  large?: boolean;
}) {
  const pct = Math.round(Math.min(1, Math.max(0, fill)) * 100);
  return (
    <svg
      aria-hidden="true"
      className={cn("shrink-0 -rotate-90", large ? "size-[18px]" : "size-3.5")}
      data-testid={ZibbySessionPanelTestId.ContextRing}
      viewBox="0 0 36 36"
    >
      <circle className="fill-none stroke-line-2" cx="18" cy="18" r="15.9" strokeWidth="5" />
      <circle
        className={cn("fill-none", warn ? "stroke-accent" : "stroke-ink-2")}
        cx="18"
        cy="18"
        pathLength={100}
        r="15.9"
        strokeDasharray={`${pct} 100`}
        strokeLinecap="round"
        strokeWidth="5"
      />
    </svg>
  );
}

/** The session panel's context footer (`.cxf`): ring + "Context 128k / 200k · 64 %" + one meter bar. */
export function ZibbySessionContext({
  label = "Session context",
  fill,
  caption,
  value,
  detail,
  warn = false,
  action,
}: ZibbySessionContextProps) {
  const pct = Math.round(Math.min(1, Math.max(0, fill)) * 100);
  return (
    <div
      aria-label={label}
      className={cn(
        "flex flex-col gap-2 border-t border-line bg-panel px-3.5 pt-2.5 pb-3",
        warn &&
          "bg-[linear-gradient(180deg,color-mix(in_srgb,var(--color-accent)_12%,transparent),transparent_80%)]",
      )}
      data-testid={ZibbySessionPanelTestId.Context}
      data-warn={warn}
      role="group"
    >
      <div className="flex items-center gap-1.5 whitespace-nowrap text-[12px] text-ink-2">
        <ZibbyContextRing large fill={fill} warn={warn} />
        {caption}
        <b className="font-mono text-[12.5px] font-semibold text-ink">{value}</b>
        {detail != null && <span className="min-w-0 truncate font-mono text-ink-3">{detail}</span>}
        <span className="flex-1" />
        <span className="shrink-0">{action}</span>
      </div>
      <div
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={pct}
        className="relative flex h-1.5 overflow-hidden rounded-[3px] bg-line-2"
        data-testid={ZibbySessionPanelTestId.ContextBar}
        role="meter"
      >
        <i
          className={cn("block h-full rounded-[3px]", warn ? "bg-accent" : "bg-ink-2")}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export interface ZibbySessionBreadcrumbProps {
  backLabel?: string;
  onBack: () => void;
  /** Middle crumbs ("Pinned"). */
  trail?: string[];
  /** The open item; omitted = just the back button. */
  current?: string;
  /** "i / N" of the open item among its siblings; omitted = no position or ↑↓. */
  position?: { index: number; total: number };
  prevLabel?: string;
  nextLabel?: string;
  onPrev?: () => void;
  onNext?: () => void;
}

/** The bar on top of an open detail (`.bc`): "‹ Session / Pinned / <title>" · "1 / 4" · ↑ ↓. */
export function ZibbySessionBreadcrumb({
  backLabel = "Session",
  onBack,
  trail = [],
  current,
  position,
  prevLabel = "Previous",
  nextLabel = "Next",
  onPrev,
  onNext,
}: ZibbySessionBreadcrumbProps) {
  return (
    <nav
      aria-label={backLabel}
      className="flex h-11 min-w-0 shrink-0 items-center gap-1 border-b border-line bg-panel px-2 font-sans text-[12px] text-ink-3"
      data-testid={ZibbySessionPanelTestId.Breadcrumb}
    >
      <button
        className={cn(
          "flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border-none bg-transparent pr-2 pl-1 text-[12px] font-medium text-ink-2 hover:bg-raised hover:text-ink",
          focusRing,
        )}
        data-testid={ZibbySessionPanelTestId.BreadcrumbBack}
        onClick={onBack}
        type="button"
      >
        <span className="inline-flex -scale-x-100">
          <Icon name="chevron" size="xs" />
        </span>
        {backLabel}
      </button>
      {trail.map((crumb) => (
        <span className="contents" key={crumb}>
          <span aria-hidden="true">/</span>
          <span className="shrink-0">{crumb}</span>
        </span>
      ))}
      {current != null && (
        <>
          <span aria-hidden="true">/</span>
          <span
            aria-current="page"
            className="min-w-0 truncate font-medium text-ink"
            data-testid={ZibbySessionPanelTestId.BreadcrumbCurrent}
          >
            {current}
          </span>
        </>
      )}
      <span className="flex-1" />
      {position && (
        <>
          <span
            className="shrink-0 px-1 font-mono text-[11px]"
            data-testid={ZibbySessionPanelTestId.BreadcrumbPosition}
          >
            {position.index} / {position.total}
          </span>
          <span className="inline-flex -rotate-90">
            <ZibbyIconButton
              data-testid={ZibbySessionPanelTestId.BreadcrumbPrev}
              disabled={!onPrev}
              icon="chevron"
              label={prevLabel}
              onClick={onPrev}
            />
          </span>
          <span className="inline-flex rotate-90">
            <ZibbyIconButton
              data-testid={ZibbySessionPanelTestId.BreadcrumbNext}
              disabled={!onNext}
              icon="chevron"
              label={nextLabel}
              onClick={onNext}
            />
          </span>
        </>
      )}
    </nav>
  );
}
