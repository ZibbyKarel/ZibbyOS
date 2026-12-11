import type { HTMLAttributes } from "react";
import { type VariantProps, cva } from "class-variance-authority";
import { type AnyStateTone, type StateTone, normalizeToneLike } from "../../stateTone";
import { cn } from "../../utils/cn";
import { Icon, type IconName } from "../Icon/Icon";

/**
 * Risk categories — the design system's one categorical palette
 * ("color = state, shape = category"; everything else is glyph + text).
 */
export type RiskKind = "payment" | "deletion" | "push" | "send";

/** The canonical {@link StateTone} palette, plus `neutral` and the risk kinds — cva's
 *  `tone` variant, resolved from {@link TagTone} via `normalizeToneLike` (see `Tag()`). */
type CanonicalTagTone = StateTone | "neutral" | RiskKind;

/** {@link CanonicalTagTone}, plus the legacy vocabulary (see {@link AnyStateTone}) —
 *  the public prop type. The legacy `accent` is excluded: a decorative amber tag is
 *  not a state (colour = state only), so it reads as `neutral` instead. */
export type TagTone = Exclude<AnyStateTone, "accent"> | "neutral" | RiskKind;

// Keyed by the canonical `StateTone` (+ `neutral` + risk kinds) — see `Tag()` for the
// resolve step; cva matches `tone` against these keys directly, so the resolve must
// happen before `tag()` is called. Bridge `.chip` look: a tinted fill, no border.
// `neutral` is the default; a state tone only when the tag carries state:
// done = ok (emerald), blocked = warn (amber), error = err (rose),
// working = vio (violet), thinking = sky.
const toneClass: Record<CanonicalTagTone, string> = {
  neutral: "text-ink-2 bg-ink/[0.045]",
  thinking: "text-state-think bg-state-think/10",
  done: "text-ok bg-ok/[0.09]",
  blocked: "text-accent-fg bg-warn/[0.12]",
  error: "text-bad bg-bad/10",
  working: "text-run bg-run/10",
  idle: "text-ink-3 bg-state-idle/10",
  payment: "text-risk-payment bg-risk-payment/10",
  deletion: "text-risk-deletion bg-risk-deletion/10",
  push: "text-risk-push bg-risk-push/10",
  send: "text-risk-send bg-risk-send/10",
};

const tag = cva(
  "inline-flex items-center gap-1 text-[11.5px] font-medium rounded-sm whitespace-nowrap",
  {
    variants: {
      tone: toneClass,
      size: {
        sm: "h-[20px] px-[7px]",
        md: "h-[24px] px-2",
      },
      // Machine data only (ids, branches, SHAs, cron) — everything else stays Geist sans.
      mono: { true: "font-mono", false: "font-sans" },
    },
    defaultVariants: { tone: "neutral", size: "sm", mono: false },
  },
);

/** Default glyph for each risk category — the canonical risk → icon mapping. */
export const riskIcon: Record<RiskKind, IconName> = {
  payment: "dollar",
  deletion: "trash",
  push: "branch",
  send: "arrow",
};

export enum TagTestId {
  Root = "tag-root",
  Icon = "tag-icon",
}

export interface TagProps
  extends
    Omit<HTMLAttributes<HTMLSpanElement>, "className">,
    Omit<VariantProps<typeof tag>, "tone"> {
  /** Toned emphasis — accepts both the canonical and the legacy vocabulary (see
   *  {@link AnyStateTone}), plus `neutral` and the risk kinds; resolved via
   *  `normalizeToneLike` before it reaches cva. */
  tone?: TagTone;
  /** Optional leading glyph (categorical marker — risk kind, channel, …). */
  icon?: IconName;
  ref?: React.Ref<HTMLSpanElement>;
}

/**
 * Rounded label tag (Bridge `.chip`): radius 6, 20px tall, a tinted fill, no border,
 * sentence case. Neutral by default; a state `tone` only when the tag carries state;
 * `mono` only for machine data. Never truncates its text.
 */
export function Tag({ tone, size, mono, icon, children, ref, ...props }: TagProps) {
  const resolvedTone = tone ? normalizeToneLike(tone) : undefined;
  return (
    <span
      className={cn(tag({ tone: resolvedTone, size, mono }))}
      data-testid={TagTestId.Root}
      ref={ref}
      {...props}
    >
      {icon && <Icon data-testid={TagTestId.Icon} name={icon} size="xs" />}
      {children}
    </span>
  );
}
