import type { ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import type { SubNavLinkComponent } from "../SubNav/SubNav";

export enum BriefingHeroTestId {
  Root = "briefing-hero-root",
  Eyebrow = "briefing-hero-eyebrow",
  Title = "briefing-hero-title",
  Lead = "briefing-hero-lead",
  Colophon = "briefing-hero-colophon",
  Counters = "briefing-hero-counters",
  /** Suffixed with the counter's `id`: `briefing-hero-counter-needs`. */
  Counter = "briefing-hero-counter",
  /** Suffixed with the counter's `id`. */
  Value = "briefing-hero-value",
  /** A counter with an `href`, suffixed with its `id`. */
  Link = "briefing-hero-link",
}

/** Colour = state only: `accent` waits on you, `error` is failing, `dim` is quiet. */
export type BriefingHeroTone = "accent" | "error" | "dim";

export interface BriefingHeroCounter {
  id: string;
  label: string;
  value: string;
  tone?: BriefingHeroTone;
  /** Where the number leads; the whole counter becomes a link. */
  href?: string;
  /** Small unit before the numeral (e.g. "$"). */
  prefix?: string;
  /** Mono sub line under the label (e.g. "of $400 · 53 %"). */
  sub?: string;
}

export interface BriefingHeroProps {
  /** Small line above the title (date, time). */
  eyebrow?: ReactNode;
  /** Mono time next to the eyebrow. */
  eyebrowTime?: string;
  /** The greeting ("Good evening.") or the empty state ("A quiet day."). */
  title?: ReactNode;
  /** The text under the title (one paragraph, or rendered markdown). */
  lead?: ReactNode;
  /** Quiet empty state: the title is set larger and lighter. */
  quiet?: boolean;
  /** Footer line under a short rule (e.g. "Written 07:02"), pinned to the bottom. */
  colophon?: ReactNode;
  /** The big numerals; omit for a text-only hero. */
  counters?: readonly BriefingHeroCounter[];
  /** `full` = desktop hero, `slim` = one-line title + small numerals (REVIEW),
   *  `phone` = 24px title + horizontally scrolling counter cards. */
  variant?: "full" | "slim" | "phone";
  ariaLabel?: string;
  /** Router-aware anchor for counter links (e.g. next/link); defaults to `<a>`. */
  linkComponent?: SubNavLinkComponent;
  ref?: Ref<HTMLElement>;
}

const TONE: Record<BriefingHeroTone | "none", string> = {
  accent: "text-accent-fg",
  error: "text-state-err",
  dim: "text-ink/25",
  none: "text-ink",
};

const TITLE = {
  full: "text-[34px] leading-[1.08] font-medium tracking-[-0.035em] @max-[520px]:text-[25px]",
  slim: "text-[20px] leading-[26px] font-medium tracking-[-0.03em]",
  phone: "text-[24px] leading-[29px] font-medium tracking-[-0.025em]",
} as const;

const VALUE = {
  full: "text-[44px] @max-[560px]:text-[32px]",
  slim: "text-[30px]",
  phone: "text-[26px]",
} as const;

/**
 * The Bridge briefing as a T0 hero: an editorial greeting (eyebrow, 34px title, lead, colophon)
 * and/or a row of mono numerals separated by hairlines, each optionally linking to its detail page.
 * Narrow containers (< 560px) wrap the numerals into two columns.
 */
export function BriefingHero({
  eyebrow,
  eyebrowTime,
  title,
  lead,
  quiet,
  colophon,
  counters = [],
  variant = "full",
  ariaLabel,
  linkComponent,
  ref,
}: BriefingHeroProps) {
  const Link = linkComponent ?? "a";
  const phone = variant === "phone";
  return (
    <section
      aria-label={ariaLabel}
      className={cn(
        "@container box-border flex h-full flex-col font-sans",
        phone ? "gap-[12px] py-[10px]" : "px-[2px] pt-[2px]",
      )}
      data-testid={BriefingHeroTestId.Root}
      data-variant={variant}
      ref={ref}
    >
      {title || lead || eyebrow ? (
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          {eyebrow && variant !== "slim" ? (
            <div
              className="mb-[10px] flex items-center gap-[10px] text-[12px] text-ink-3 first-letter:uppercase"
              data-testid={BriefingHeroTestId.Eyebrow}
            >
              <span>{eyebrow}</span>
              {eyebrowTime ? <span className="font-mono text-[11.5px]">{eyebrowTime}</span> : null}
            </div>
          ) : null}
          {title ? (
            <h2
              className={cn(
                TITLE[variant],
                "mb-[12px] text-balance text-ink",
                quiet &&
                  "!text-[46px] !font-normal !text-ink-2 !tracking-[-0.04em] @max-[520px]:!text-[34px]",
              )}
              data-testid={BriefingHeroTestId.Title}
            >
              {title}
            </h2>
          ) : null}
          {lead ? (
            <div
              className={cn(
                "max-w-[64ch] text-pretty text-ink-2",
                phone
                  ? "text-[14px] leading-[1.55]"
                  : "text-[15.5px] leading-[1.62] @max-[520px]:text-[14px] @max-[520px]:leading-[1.55]",
              )}
              data-testid={BriefingHeroTestId.Lead}
            >
              {lead}
            </div>
          ) : null}
        </div>
      ) : null}
      {colophon ? (
        <div
          className="mt-auto flex items-center gap-[10px] pt-[14px] text-[11.5px] text-ink-3 before:h-px before:w-[28px] before:bg-line-2 before:content-['']"
          data-testid={BriefingHeroTestId.Colophon}
        >
          {colophon}
        </div>
      ) : null}
      {counters.length > 0 ? (
        <div
          className={cn(
            "flex min-h-0 flex-1 items-stretch",
            phone
              ? "flex-none gap-[8px] overflow-x-auto pb-[4px] [scrollbar-width:none]"
              : "@max-[560px]:grid @max-[560px]:grid-cols-2 @max-[560px]:content-start",
          )}
          data-testid={BriefingHeroTestId.Counters}
        >
          {counters.map((c) => {
            const body = (
              <>
                <span
                  className={cn(
                    VALUE[variant],
                    "font-mono font-normal leading-none tracking-[-0.05em] tabular-nums",
                    TONE[c.tone ?? "none"],
                  )}
                  data-testid={`${BriefingHeroTestId.Value}-${c.id}`}
                >
                  {c.prefix ? (
                    <small className="mr-px text-[20px] tracking-[-0.02em] text-ink-3">
                      {c.prefix}
                    </small>
                  ) : null}
                  {c.value}
                </span>
                <span
                  className={cn(
                    "flex items-center gap-[6px] whitespace-nowrap text-[12px]",
                    c.tone === "accent" ? "text-accent-fg" : "text-ink-3",
                  )}
                >
                  {c.tone === "accent" ? (
                    <i aria-hidden className="size-[6px] rounded-full bg-current" />
                  ) : null}
                  {c.label}
                </span>
                {c.sub ? <span className="font-mono text-[11px] text-ink-3">{c.sub}</span> : null}
              </>
            );
            return (
              <div
                className={cn(
                  "flex flex-col justify-center",
                  phone
                    ? "min-w-[92px] flex-none gap-[4px] rounded-[12px] border border-line bg-panel px-[12px] py-[10px]"
                    : cn(
                        "min-w-0 flex-1 basis-0 border-l border-line px-[16px] pt-[6px] pb-[8px] first:border-l-0 first:pl-[10px] @max-[560px]:odd:border-l-0 @max-[560px]:odd:pl-[10px] @max-[560px]:nth-[n+3]:border-t @max-[560px]:nth-[n+3]:pt-[10px]",
                        variant === "slim" ? "gap-[4px]" : "gap-[8px]",
                      ),
                )}
                data-testid={`${BriefingHeroTestId.Counter}-${c.id}`}
                key={c.id}
              >
                {c.href ? (
                  <Link
                    className={cn(
                      "flex flex-col rounded-sm no-underline hover:opacity-80",
                      variant === "slim" ? "gap-[4px]" : "gap-[8px]",
                      focusRing,
                    )}
                    data-testid={`${BriefingHeroTestId.Link}-${c.id}`}
                    href={c.href}
                  >
                    {body}
                  </Link>
                ) : (
                  body
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
