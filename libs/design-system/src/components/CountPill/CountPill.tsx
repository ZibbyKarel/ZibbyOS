export enum CountPillTestId {
  Root = "count-pill-root",
}

export interface CountPillProps {
  children: number | string;
  /** Accessible name when the bare number is not self-explanatory ("3 own settings"). */
  ariaLabel?: string;
}

/** The small mono count badge (override counts in the scope list and legend). */
export function CountPill({ children, ariaLabel }: CountPillProps) {
  return (
    <span
      aria-label={ariaLabel}
      className="inline-grid h-[19px] min-w-5 place-items-center rounded-full bg-raised px-1.5 font-mono text-[11px] font-semibold text-ink shadow-[inset_0_0_0_1px_var(--color-line-2)]"
      data-testid={CountPillTestId.Root}
      role={ariaLabel ? "img" : undefined}
    >
      {children}
    </span>
  );
}
