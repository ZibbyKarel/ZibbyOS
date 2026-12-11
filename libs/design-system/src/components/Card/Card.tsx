import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { Container } from "../Container/Container";
import { Row } from "../Stack/Stack";
import type { Padding } from "../../tokens";
import { type AnyStateTone, type StateTone, normalizeStateTone } from "../../stateTone";

export enum CardTestId {
  Root = "card-root",
  Header = "card-header",
  Content = "card-content",
  Footer = "card-footer",
}

export interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  background?: "elevated" | "raised" | "surface" | "panel" | "background" | "accent";
  bordered?: boolean;
  borderStyle?: "solid" | "dashed";
  /** One step above surface — elevated background, strong border, elevation shadow.
   *  A shorthand that wins over `background`/`shadow`. */
  elevated?: boolean;
  /** Clip content to the card radius (`overflow-hidden`) — for edge-to-edge bodies. */
  clip?: boolean;
  interactive?: boolean;
  radius?: "none" | "sm" | "default" | "lg" | "xl";
  shadow?: "none" | "card" | "dropdown" | "modal";
  animate?: "none" | "fade" | "scale";
  /** State hairline (design language: colour = state only, no glow). `working` also gets
   *  the faint violet surface tint of a running card; `blocked` is the amber "needs you"
   *  hairline; `error` a rose hairline; every other state stays neutral (a pill carries it). */
  tone?: AnyStateTone;
  /** Render as a selectable button (forwards onClick / aria-pressed). */
  as?: "div" | "button";
  /** Only meaningful with `as="button"` — defaults to `"button"` so the card
   *  never falls back to the HTML default of `"submit"` inside a `<form>`. */
  type?: "button" | "submit" | "reset";
  /** Highlighted selected state (accent border + ring). */
  selected?: boolean;
  /** Forces a solid `--ink` border, independent of `tone`/`elevated`/`selected` —
   *  the org map's focus panel, which a selected department's connector stub
   *  visually continues into (DS.md §8). */
  borderTone?: "ink" | "line-2";
  header?: ReactNode;
  footer?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

const bgClasses: Record<NonNullable<CardProps["background"]>, string> = {
  elevated: "bg-elevated",
  raised: "bg-raised",
  surface: "bg-surface",
  panel: "bg-surface-panel",
  background: "bg-background",
  /** A faint accent-tinted surface (Phase 33's Chat message backgrounds) —
   *  distinguishes a role/state at a glance without a border or glow. */
  accent: "bg-accent-dim",
};

const radiusClasses: Record<NonNullable<CardProps["radius"]>, string> = {
  none: "rounded-none",
  sm: "rounded-sm",
  default: "rounded",
  lg: "rounded-lg",
  xl: "rounded-xl",
};

const shadowClasses: Record<NonNullable<CardProps["shadow"]>, string> = {
  none: "",
  card: "shadow-card",
  dropdown: "shadow-dropdown",
  modal: "shadow-modal",
};

const animateClasses: Record<NonNullable<CardProps["animate"]>, string> = {
  none: "",
  fade: "animate-fade-in",
  scale: "animate-scale-in",
};

// Keyed by the canonical `StateTone` (`tone` is normalized first). Only the states the
// operator must notice tint the frame; done/thinking/idle fall through to the neutral
// border chain (`borderTone` / `elevated`) — a pill carries their state.
const toneBorder: Partial<Record<StateTone, string>> = {
  blocked: "border-warn/35",
  error: "border-bad/30",
  working: "border-run/[0.28]",
};

/** The running card's faint violet surface (8 % fading out). */
const workingTint =
  "bg-[linear-gradient(180deg,color-mix(in_srgb,var(--color-run)_8%,transparent),transparent)]";

export function Card({
  background = "surface",
  bordered = true,
  borderStyle = "solid",
  elevated = false,
  clip = false,
  interactive = false,
  radius = "default",
  shadow = "none",
  animate = "none",
  tone,
  as: Tag = "div",
  type,
  selected = false,
  borderTone,
  header,
  footer,
  children,
  ref,
  ...rest
}: CardProps) {
  const resolvedTone = tone ? normalizeStateTone(tone) : undefined;
  return (
    <Tag
      data-testid={CardTestId.Root}
      // `Tag` is a union ("div" | "button"), so JSX resolves the prop type for
      // `{...rest}` as the intersection of both intrinsic element prop sets —
      // TS can't know at this point which element `rest`'s event handlers were
      // typed against, so a same-shape intersection cast (not `any`) is the
      // narrowest fix; the `as="button"` branch is exercised by Card.test.tsx.
      {...(rest as HTMLAttributes<HTMLDivElement> & ButtonHTMLAttributes<HTMLButtonElement>)}
      className={cn(
        "relative group",
        elevated ? "bg-elevated" : bgClasses[background],
        radiusClasses[radius],
        elevated ? "shadow-[var(--shadow-elevated)]" : shadowClasses[shadow],
        animateClasses[animate],
        clip && "overflow-hidden",
        bordered &&
          cn(
            "border",
            (resolvedTone && toneBorder[resolvedTone]) ??
              (borderTone === "ink"
                ? "border-ink"
                : borderTone === "line-2" || elevated
                  ? "border-line-2"
                  : "border-line"),
          ),
        resolvedTone === "working" && workingTint,
        borderStyle === "dashed" && "border-dashed",
        Tag === "button" && cn("w-full text-left cursor-pointer", focusRing),
        interactive &&
          "transition-colors duration-150 motion-reduce:transition-none hover:border-line-2 hover:bg-elevated",
        selected && "border-accent/30 bg-accent/[0.08]",
      )}
      ref={ref as Ref<HTMLDivElement & HTMLButtonElement>}
      type={Tag === "button" ? (type ?? "button") : undefined}
    >
      {header && <CardHeader>{header}</CardHeader>}
      {children}
      {footer && <CardFooter>{footer}</CardFooter>}
    </Tag>
  );
}

export function CardHeader({ children }: { children: ReactNode }) {
  return (
    <div
      className="px-[14px] py-3 border-b border-line font-sans text-widget-t2 text-ink"
      data-testid={CardTestId.Header}
    >
      {children}
    </div>
  );
}

export function CardContent({
  children,
  padding = "200",
}: {
  children: ReactNode;
  padding?: Padding;
}) {
  return (
    <Container data-testid={CardTestId.Content} padding={padding}>
      {children}
    </Container>
  );
}

export function CardFooter({ children }: { children: ReactNode }) {
  return (
    <div className="px-[14px] py-[10px] border-t border-line" data-testid={CardTestId.Footer}>
      <Row gap="100">{children}</Row>
    </div>
  );
}

export function CardActions({ children }: { children: ReactNode }) {
  return <CardFooter>{children}</CardFooter>;
}
