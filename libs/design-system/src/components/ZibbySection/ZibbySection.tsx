import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";

export enum ZibbySectionTestId {
  Root = "zibby-section-root",
  OrbButton = "zibby-section-orb-button",
  OrbSlot = "zibby-section-orb-slot",
  StatusButton = "zibby-section-status-button",
  CompanyButton = "zibby-section-company-button",
  CompanyLogo = "zibby-section-company-logo",
}

/** Whether Zibby runs: `run` violet, `auto` amber (full Automat), `paused` muted. */
export type ZibbyStatus = "run" | "auto" | "paused";

const sectionTone: Record<ZibbyStatus, string> = {
  paused: "border-line-2 bg-ink/[0.04] text-ink-3",
  auto: "border-accent bg-accent/[0.18] text-accent-fg shadow-[0_0_10px_0_color-mix(in_srgb,var(--color-accent)_30%,transparent)]",
  run: "border-state-work bg-state-work/[0.18] text-state-work shadow-[0_0_10px_0_color-mix(in_srgb,var(--color-state-work)_30%,transparent)]",
};

export interface ZibbySectionProps {
  status: ZibbyStatus;
  /** Accessible name of the group, e.g. "Zibby". */
  ariaLabel: string;
  /** A `ZibbySectionOrbButton` and the status button (optionally wrapped in a popover anchor). */
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

/**
 * The header's Zibby section: a 32px pill split into segments (orb | status | optional company), tinted
 * by the status (violet running / amber full Automat / muted paused). The segments inherit its colour.
 * Prominence grows with autonomy: calm when paused/manual, a solid border and static halo in
 * Poloautomat (violet) and Automat (amber). No animated glow: a pulsing box-shadow repaints every
 * frame and stutters in the header.
 */
export function ZibbySection({ status, ariaLabel, children, ref }: ZibbySectionProps) {
  return (
    <div
      aria-label={ariaLabel}
      className={cn(
        "inline-flex h-8 items-stretch rounded-full border transition-colors motion-reduce:transition-none [&>span]:flex [&>button:last-child]:rounded-r-full [&>span:last-child>button]:rounded-r-full",
        sectionTone[status],
      )}
      data-status={status}
      data-testid={ZibbySectionTestId.Root}
      ref={ref}
      role="group"
    >
      {children}
    </div>
  );
}

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children" | "type">;

export interface ZibbySectionOrbButtonProps extends ButtonProps {
  /** The orb (pass `<ZibbyOrb size={20} />`). */
  orb: ReactNode;
  /** Visible label; omit when compact. */
  children?: ReactNode;
  /** Accessible name (required: it carries the shortcut). */
  "aria-label": string;
  ref?: Ref<HTMLButtonElement>;
}

export function ZibbySectionOrbButton({ orb, children, ref, ...rest }: ZibbySectionOrbButtonProps) {
  return (
    <button
      className={cn(
        "inline-flex cursor-pointer items-center gap-[7px] rounded-l-full pr-2.5 pl-1.5 font-sans text-[12.5px] font-medium whitespace-nowrap text-inherit",
        "transition-colors hover:bg-current/10 motion-reduce:transition-none",
        !children && "pr-1",
        focusRing,
      )}
      data-testid={ZibbySectionTestId.OrbButton}
      ref={ref}
      type="button"
      {...rest}
    >
      <span className="grid size-5 place-items-center" data-testid={ZibbySectionTestId.OrbSlot}>
        {orb}
      </span>
      {children}
    </button>
  );
}

export interface ZibbySectionStatusButtonProps extends ButtonProps {
  /** The status text, e.g. "Běží" (the status never relies on colour alone). */
  label: string;
  /** Accessible name (required). */
  "aria-label": string;
  ref?: Ref<HTMLButtonElement>;
}

export function ZibbySectionStatusButton({ label, ref, ...rest }: ZibbySectionStatusButtonProps) {
  return (
    <button
      className={cn(
        "inline-flex h-full cursor-pointer items-center gap-1.5 border-l pr-2.5 pl-2.5 font-sans text-[12.5px] font-medium whitespace-nowrap text-inherit",
        "border-[color-mix(in_srgb,currentColor_30%,transparent)]",
        "transition-colors hover:bg-current/10 aria-expanded:bg-current/10 motion-reduce:transition-none",
        focusRing,
      )}
      data-testid={ZibbySectionTestId.StatusButton}
      ref={ref}
      type="button"
      {...rest}
    >
      {label}
    </button>
  );
}

export interface ZibbySectionCompanyButtonProps extends ButtonProps {
  /** The company logo / avatar (about 20px). */
  logo: ReactNode;
  /** Company name; omit for the compact, logo-only segment. */
  label?: string;
  /** Accessible name (required), e.g. "Active company: Acme". */
  "aria-label": string;
  ref?: Ref<HTMLButtonElement>;
}

export function ZibbySectionCompanyButton({
  logo,
  label,
  ref,
  ...rest
}: ZibbySectionCompanyButtonProps) {
  return (
    <button
      className={cn(
        "inline-flex h-full cursor-pointer items-center gap-1.5 border-l pl-2 font-sans text-[12.5px] font-medium whitespace-nowrap text-inherit",
        "border-[color-mix(in_srgb,currentColor_30%,transparent)]",
        label ? "pr-2.5" : "pr-2",
        "transition-colors hover:bg-current/10 aria-expanded:bg-current/10 motion-reduce:transition-none",
        focusRing,
      )}
      data-testid={ZibbySectionTestId.CompanyButton}
      ref={ref}
      type="button"
      {...rest}
    >
      <span className="grid size-5 place-items-center" data-testid={ZibbySectionTestId.CompanyLogo}>
        {logo}
      </span>
      {label && <span className="max-w-[14ch] truncate">{label}</span>}
    </button>
  );
}
