import type { ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import type { SubNavLinkComponent } from "../SubNav/SubNav";
import type { SegmentedBarTone } from "../SegmentedBar/SegmentedBar";

export enum CountGridTestId {
  Root = "count-grid-root",
  Cell = "count-grid-cell",
}

export interface CountGridItem {
  id: string;
  label: ReactNode;
  value: number | string;
  /** State colour of the round 7px dot before the label; omit for none. */
  tone?: SegmentedBarTone;
  href?: string;
  testId?: string;
}

export interface CountGridProps {
  items: readonly CountGridItem[];
  /** Router-aware anchor (next/link). */
  linkComponent?: SubNavLinkComponent;
  /** Two columns give long labels room; three by default. */
  cols?: 2 | 3;
  ref?: Ref<HTMLDivElement>;
}

const SQ: Record<SegmentedBarTone, string> = {
  run: "bg-run",
  warn: "bg-warn",
  ok: "bg-ok",
  bad: "bg-bad",
  idle: "bg-ink-3",
};

const COLS: Record<2 | 3, string> = { 2: "grid-cols-2", 3: "grid-cols-3" };

/** Counts by state: dot + sentence-case label + mono number on one line, in a 2- or 3-column grid whose cells deep-link (design `.pj-c`). */
export function CountGrid({ items, linkComponent, cols = 3, ref }: CountGridProps) {
  const Link = linkComponent ?? "a";
  return (
    <div
      className={cn("-mx-[6px] grid gap-x-[4px] gap-y-[2px]", COLS[cols])}
      data-testid={CountGridTestId.Root}
      ref={ref}
    >
      {items.map((it) => {
        const body = (
          <>
            <span className="inline-flex min-w-0 items-center gap-[5px]">
              {it.tone && (
                <i aria-hidden className={cn("size-[7px] shrink-0 rounded-full", SQ[it.tone])} />
              )}
              <span
                className="truncate"
                title={typeof it.label === "string" ? it.label : undefined}
              >
                {it.label}
              </span>
            </span>
            <b
              className={cn(
                "shrink-0 font-mono text-[12.5px] font-medium tabular-nums",
                it.value === 0 || it.value === "0" ? "font-normal text-ink-3" : "text-ink",
              )}
            >
              {it.value}
            </b>
          </>
        );
        const cls = cn(
          "flex h-[26px] min-w-0 items-center justify-between gap-[6px] rounded-[7px] px-[6px] text-[11.5px] text-ink-2 no-underline hover:bg-ink/5 hover:text-ink",
          focusRing,
        );
        return it.href ? (
          <Link
            className={cls}
            data-testid={it.testId ?? CountGridTestId.Cell}
            href={it.href}
            key={it.id}
          >
            {body}
          </Link>
        ) : (
          <div className={cls} data-testid={it.testId ?? CountGridTestId.Cell} key={it.id}>
            {body}
          </div>
        );
      })}
    </div>
  );
}
