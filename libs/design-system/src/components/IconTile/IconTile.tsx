"use client";

import type { HTMLAttributes, ReactNode, Ref } from "react";
import { useState } from "react";
import type { Size } from "../../tokens";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import type { IconName } from "../Icon/Icon";
import { Icon } from "../Icon/Icon";

export enum IconTileTestId {
  Root = "icon-tile-root",
  Image = "icon-tile-image",
}

export type IconTileSize = "xs" | "mini" | "compact" | "snug" | "sm" | "md" | "lg" | "xl";
/** `accent` / `neutral`, plus the state tints (`ok` emerald, `warn` amber, `bad` rose, `run` violet) — colour only when the tile carries state. */
export type IconTileTone = "accent" | "neutral" | "ok" | "warn" | "bad" | "run";
export type IconTileRadius = "sm" | "default";
export type IconTileShape = "square" | "circle";

/** Outer tile diameter in px, sealed to a small scale. */
const tilePx: Record<IconTileSize, number> = {
  xs: 16,
  /** The narrow widget card's header glyph (`.wc.nar .wc-ic`). */
  mini: 22,
  compact: 24,
  snug: 28,
  sm: 30,
  md: 34,
  lg: 44,
  xl: 56,
};

/** Inner glyph size paired to each tile size. */
const innerIcon: Record<IconTileSize, Size> = {
  xs: "xs",
  mini: "sm",
  compact: "sm",
  snug: "sm",
  sm: "sm",
  md: "md",
  lg: "lg",
  xl: "xl",
};

const toneClass: Record<IconTileTone, string> = {
  accent: "border-accent/35 bg-accent/[0.12] text-accent-fg",
  neutral: "border-line bg-panel-2 text-ink-2",
  ok: "border-ok/30 bg-ok/[0.1] text-ok",
  warn: "border-warn/30 bg-warn/[0.1] text-warn",
  bad: "border-bad/30 bg-bad/[0.1] text-bad",
  run: "border-run/30 bg-run/[0.1] text-run",
};

/** Outline (unfilled) variant: a stronger border, no background. */
const outlineToneClass: Record<IconTileTone, string> = {
  accent: "border-accent/35 text-accent-fg",
  neutral: "border-line text-ink-3",
  ok: "border-ok/40 text-ok",
  warn: "border-warn/40 text-warn",
  bad: "border-bad/40 text-bad",
  run: "border-run/40 text-run",
};

const radiusClass: Record<IconTileRadius, string> = {
  sm: "rounded-sm",
  default: "rounded",
};

export interface IconTileProps extends Omit<HTMLAttributes<HTMLElement>, "className"> {
  /** Glyph rendered inside the tile (ignored when `children` is provided). */
  glyph?: IconName;
  /**
   * Custom image (e.g. a project logo data URI) filling the tile. Takes priority
   * over `glyph`/`children`; falls back to them automatically if the image fails
   * to load.
   */
  src?: string;
  /** Accessible alt text for `src`. */
  alt?: string;
  size?: IconTileSize;
  tone?: IconTileTone;
  radius?: IconTileRadius;
  shape?: IconTileShape;
  /** Filled tile (background tint) when true; outline-only when false. */
  filled?: boolean;
  /**
   * Hex colour (e.g. a department colour) tinting border, background and glyph in
   * place of `tone`. Background tint only applies when `filled`.
   */
  color?: string;
  /** Add the accent glow halo (used for "launched"/confirmation states). */
  glow?: boolean;
  /** Render hover/focus affordances; pair with `as="button"` for click targets. */
  interactive?: boolean;
  as?: "span" | "div" | "button";
  /** Only meaningful with `as="button"` — defaults to `"button"` so the tile never
   *  falls back to the HTML default of `"submit"` inside a `<form>`. */
  type?: "button" | "submit" | "reset";
  children?: ReactNode;
  ref?: Ref<HTMLElement>;
}

/**
 * A bordered, centered frame holding a single glyph — the recurring "accent
 * icon tile" used across cards, modals and empty states.
 */
export function IconTile({
  glyph,
  src,
  alt,
  size = "md",
  tone = "accent",
  radius = "sm",
  shape = "square",
  filled = true,
  glow = false,
  color,
  interactive = false,
  as: Tag = "span",
  type,
  children,
  style,
  ref,
  ...rest
}: IconTileProps) {
  const px = tilePx[size];
  // Reset the failure flag whenever the image source changes, so swapping to a
  // new (valid) src always gets a fresh load attempt instead of sticking on the
  // previous fallback. Adjusted during render (React's documented pattern for
  // resetting state on a prop change) rather than in an effect, which would
  // cause an extra render pass.
  const [imageFailed, setImageFailed] = useState(false);
  const [trackedSrc, setTrackedSrc] = useState(src);
  if (src !== trackedSrc) {
    setTrackedSrc(src);
    setImageFailed(false);
  }

  const showImage = Boolean(src) && !imageFailed;

  return (
    <Tag
      className={cn(
        "grid shrink-0 place-items-center overflow-hidden border",
        shape === "circle" ? "rounded-full" : radiusClass[radius],
        filled ? toneClass[tone] : outlineToneClass[tone],
        // DS.md §1.2/§6 has no glow/blur — a "lit" tile reads through a second,
        // emphasized hairline instead of a box-shadow bloom.
        glow && "ring-1 ring-accent/50",
        interactive &&
          cn(
            "cursor-pointer transition-colors hover:border-line-2 hover:text-ink motion-reduce:transition-none",
            focusRing,
          ),
      )}
      data-testid={IconTileTestId.Root}
      ref={ref as Ref<HTMLSpanElement & HTMLDivElement & HTMLButtonElement>}
      style={{
        width: px,
        height: px,
        ...(color
          ? {
              color,
              borderColor: filled ? `color-mix(in srgb, ${color} 35%, transparent)` : color,
              ...(filled
                ? { backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)` }
                : {}),
            }
          : {}),
        ...style,
      }}
      type={Tag === "button" ? (type ?? "button") : undefined}
      {...rest}
    >
      {showImage ? (
        <img
          alt={alt ?? ""}
          className="h-full w-full object-cover"
          data-testid={IconTileTestId.Image}
          onError={() => setImageFailed(true)}
          src={src}
        />
      ) : (
        (children ?? (glyph ? <Icon name={glyph} size={innerIcon[size]} /> : null))
      )}
    </Tag>
  );
}
