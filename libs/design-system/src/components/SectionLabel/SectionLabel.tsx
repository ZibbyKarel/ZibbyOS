import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { Row } from "../Stack/Stack";
import { Typography } from "../Typography/Typography";

export enum SectionLabelTestId {
  Root = "section-label-root",
  Index = "section-label-index",
  Text = "section-label-text",
  Action = "section-label-action",
  Count = "section-label-count",
  Rule = "section-label-rule",
}

/** The caption type of {@link SectionLabel} (= `Typography type="label"`: 12 / 16 / 500,
 *  Geist, sentence case, no letter-spacing) without its colour — for a caption that
 *  inherits its colour (e.g. on an inverted pill). */
export const captionTypeClass = "font-sans text-[12px] leading-[16px] font-medium";

/** The one small-caption style: identical to the {@link SectionLabel} text (ink-3). Use it
 *  for eyebrows / kicker / group labels inside DS components instead of caps labels. */
export const captionClass = `${captionTypeClass} text-ink-3`;

export interface SectionLabelProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  /** Zero-padded ordinal rendered before the label — `index={3}` → `"03 — "`
   *  (DS.md §8's `"03 — ORG MAP"` section header). */
  index?: number;
  /** Widget-body label (Bridge widgets `.lbl2`): 11px / 500 uppercase, .06em tracking. Opt-in; the default look is unchanged. */
  caps?: boolean;
  /** Mono zero-padded count after the text (`caps` only). */
  count?: number;
  /** `accent` = amber, only for "needs you" sections (`caps` only). */
  tone?: "default" | "accent";
  /** Hairline from the label to the end of the line (`caps` only). */
  rule?: boolean;
  children: ReactNode;
  /** Right-aligned slot (a link, a count, a control). */
  action?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

/** Section header — sentence-case 12 / 500 / ink-3 (Bridge `.zl`), optionally
 *  ordinal-prefixed, with an optional right-aligned action slot. */
export function SectionLabel({
  index,
  caps = false,
  count,
  tone = "default",
  rule = false,
  children,
  action,
  ref,
  ...rest
}: SectionLabelProps) {
  if (caps) {
    return (
      <div
        className={cn(
          "flex items-center gap-[8px] text-[11px] font-medium uppercase tracking-[0.06em]",
          tone === "accent" ? "text-accent-fg" : "text-ink-3",
        )}
        data-testid={SectionLabelTestId.Root}
        data-tone={tone}
        ref={ref}
        {...rest}
      >
        <span data-testid={SectionLabelTestId.Text}>{children}</span>
        {count !== undefined && (
          <span className="font-mono tracking-normal" data-testid={SectionLabelTestId.Count}>
            {String(count).padStart(2, "0")}
          </span>
        )}
        {rule && (
          <span aria-hidden className="h-px flex-1 bg-line" data-testid={SectionLabelTestId.Rule} />
        )}
        {action && <span data-testid={SectionLabelTestId.Action}>{action}</span>}
      </div>
    );
  }
  return (
    <Row data-testid={SectionLabelTestId.Root} gap="150" justify="between" ref={ref} {...rest}>
      <Typography data-testid={SectionLabelTestId.Text} type="label">
        {index !== undefined && (
          <span data-testid={SectionLabelTestId.Index}>{String(index).padStart(2, "0")} — </span>
        )}
        {children}
      </Typography>
      {action && <span data-testid={SectionLabelTestId.Action}>{action}</span>}
    </Row>
  );
}
