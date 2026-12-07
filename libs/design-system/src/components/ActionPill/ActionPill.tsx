import type { ReactNode } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { Icon, type IconName } from "../Icon/Icon";

export enum ActionPillTestId {
  Root = "action-pill-root",
  Lead = "action-pill-lead",
  Open = "action-pill-open",
  Sub = "action-pill-sub",
  Add = "action-pill-add",
}

/** State carried by the sub-label: target (default), `auto` (mono), queued (sky + spinner), missing target (rose + alert). */
export type ActionPillSubTone = "default" | "auto" | "queued" | "missing";

const SUB_TONE: Record<ActionPillSubTone, string> = {
  default: "text-ink-3",
  auto: "font-mono text-ink-3",
  queued: "text-[color:var(--color-state-think)]",
  missing: "text-[color:var(--color-state-err)]",
};

export interface ActionPillProps {
  label: ReactNode;
  /** Small text after the label (target, "Queued"). */
  sub?: ReactNode;
  /** Colours the sub-label by state. Default `default`. */
  subTone?: ActionPillSubTone;
  /** `danger` turns the lead into a rose delete button (edit mode). */
  leadTone?: "default" | "danger";
  /** Glyph in the round lead button. Default `play`. */
  leadIcon?: IconName;
  /** Accessible name of the lead button (required: it is icon-only). */
  leadLabel: string;
  onLead: () => void;
  leadDisabled?: boolean;
  /** Overrides the lead button's test id. */
  leadTestId?: string;
  /** Opens the detail; omit to render the label as plain text. */
  onOpen?: () => void;
  /** Unique row key (`data-rk`). */
  rowKey?: string;
  selected?: boolean;
}

/** Chip-palette pill: a round lead button (run) beside the label (opens the detail). */
export function ActionPill({
  label,
  sub,
  subTone = "default",
  leadTone = "default",
  leadIcon = "play",
  leadLabel,
  onLead,
  leadDisabled = false,
  leadTestId = ActionPillTestId.Lead,
  onOpen,
  rowKey,
  selected = false,
}: ActionPillProps) {
  const text = (
    <span className="flex min-w-0 flex-col justify-center leading-[1.25]">
      <b className="truncate text-[13px] font-medium text-ink">{label}</b>
      {sub ? (
        <small
          className={cn(
            "inline-flex items-center gap-[4px] whitespace-nowrap text-[11px]",
            SUB_TONE[subTone],
          )}
          data-testid={ActionPillTestId.Sub}
        >
          {subTone === "queued" ? (
            <span className="block size-[10px] shrink-0 rounded-full border-[1.5px] border-current/30 border-t-current animate-spinner motion-reduce:animate-none" />
          ) : null}
          {subTone === "missing" ? <Icon name="warn" size="xs" /> : null}
          {sub}
        </small>
      ) : null}
    </span>
  );
  return (
    <span
      className={cn(
        "inline-flex h-[44px] max-w-full items-center rounded-full border border-line-2 bg-panel text-body hover:border-ink-3",
        leadTone === "danger" && "border-dashed",
        selected && "ring-2 ring-accent",
      )}
      data-rk={rowKey}
      data-testid={ActionPillTestId.Root}
    >
      <button
        aria-label={leadLabel}
        className={cn(
          "ml-[5px] mr-[2px] grid size-[32px] flex-none cursor-pointer appearance-none place-items-center rounded-full disabled:cursor-default disabled:opacity-50",
          leadTone === "danger"
            ? "bg-[color-mix(in_srgb,var(--color-state-err)_14%,transparent)] text-[color:var(--color-state-err)]"
            : "bg-ink text-on-ink hover:bg-accent hover:text-accent-contrast",
          focusRing,
        )}
        data-testid={leadTestId}
        disabled={leadDisabled}
        onClick={onLead}
        type="button"
      >
        <Icon name={leadIcon} size="xs" />
      </button>
      {onOpen ? (
        <button
          aria-pressed={selected}
          className={cn(
            "h-full min-w-0 cursor-pointer appearance-none rounded-r-full pl-[6px] pr-[16px] text-left",
            focusRing,
          )}
          data-testid={ActionPillTestId.Open}
          onClick={onOpen}
          type="button"
        >
          {text}
        </button>
      ) : (
        <span className="flex h-full min-w-0 items-center pl-[6px] pr-[16px]">{text}</span>
      )}
    </span>
  );
}

export interface ActionPillAddProps {
  children: ReactNode;
  onClick: () => void;
  /** Overrides the default test id. */
  "data-testid"?: string;
}

/** The dashed "add" pill that ends the palette. */
export function ActionPillAdd({ children, onClick, "data-testid": testId }: ActionPillAddProps) {
  return (
    <button
      className={cn(
        "inline-flex h-[44px] cursor-pointer appearance-none items-center gap-[8px] rounded-full border border-dashed border-line-2 bg-transparent pl-[14px] pr-[16px] text-body text-ink-3 hover:border-ink-3 hover:text-ink",
        focusRing,
      )}
      data-testid={testId ?? ActionPillTestId.Add}
      onClick={onClick}
      type="button"
    >
      <Icon name="plus" size="xs" />
      {children}
    </button>
  );
}

export interface ActionPaletteProps {
  children?: ReactNode;
}

/** Wrapping row of pills. */
export function ActionPalette({ children }: ActionPaletteProps) {
  return <div className="flex flex-wrap gap-[8px] px-[10px] pb-[8px] pt-[4px]">{children}</div>;
}
