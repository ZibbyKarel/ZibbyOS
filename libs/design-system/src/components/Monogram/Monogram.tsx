import type { Ref } from "react";
import { cn } from "../../utils/cn";

export enum MonogramTestId {
  Root = "monogram-root",
}

export type MonogramSize = "xs" | "sm" | "md" | "lg";

/** xs 18 (inline mentions) · sm 24 (rows, breadcrumbs) · md 36 (tile) · lg 64 (portrait). */
const sizeClass: Record<MonogramSize, string> = {
  xs: "size-[18px] rounded-[5px] text-[8px]",
  sm: "size-[24px] rounded-[7px] text-[10px]",
  md: "size-[36px] rounded-[10px] text-[12px]",
  lg: "size-[64px] rounded-[16px] text-[20px]",
};

export interface MonogramProps {
  /** Full name — the initials derive from it. */
  name: string;
  size?: MonogramSize;
  ref?: Ref<HTMLSpanElement>;
}

/** First letter plus the next lowercase letter of the first word, or two initials of a two-word name. */
export function monogramInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const [first = "", second] = words;
  if (second) return (first.charAt(0) + second.charAt(0)).toUpperCase();
  return first.charAt(0).toUpperCase() + first.charAt(1).toLowerCase();
}

/** A neutral monogram tile (design `.mono2`): ink-2 initials on p2 with a hairline — no
 *  name-derived colour (colour is state only). */
export function Monogram({ name, size = "md", ref }: MonogramProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-grid shrink-0 place-items-center border border-line bg-panel-2 leading-none font-semibold tracking-[-0.02em] text-ink-2",
        sizeClass[size],
      )}
      data-testid={MonogramTestId.Root}
      ref={ref}
      title={name}
    >
      {monogramInitials(name)}
    </span>
  );
}
