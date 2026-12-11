import type { HTMLAttributes, ReactNode, Ref } from "react";
import { Row } from "../Stack/Stack";
import { Typography } from "../Typography/Typography";

export enum SectionLabelTestId {
  Root = "section-label-root",
  Index = "section-label-index",
  Text = "section-label-text",
  Action = "section-label-action",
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
  children: ReactNode;
  /** Right-aligned slot (a link, a count, a control). */
  action?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

/** Section header — sentence-case 12 / 500 / ink-3 (Bridge `.zl`), optionally
 *  ordinal-prefixed, with an optional right-aligned action slot. */
export function SectionLabel({ index, children, action, ref, ...rest }: SectionLabelProps) {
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
