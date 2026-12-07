import type { ReactNode } from "react";
import { cn } from "../../utils/cn";
import { focusRingInset } from "../../utils/focus";

export enum TileGridTestId {
  Root = "tile-grid-root",
  Tile = "tile-grid-tile",
  Title = "tile-grid-title",
  Sub = "tile-grid-sub",
  Status = "tile-grid-status",
  Dot = "tile-grid-dot",
}

export interface TileGridProps {
  children?: ReactNode;
}

/** Tile mosaic: auto-fill columns of at least 170px, each row growing to fill the width. */
export function TileGrid({ children }: TileGridProps) {
  return (
    <div
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,170px),1fr))] gap-[14px] px-[12px] pb-[12px] pt-[4px]"
      data-testid={TileGridTestId.Root}
    >
      {children}
    </div>
  );
}

export type TileDotShape = "solid" | "hollow" | "dashed" | "faint";
export type TileDotTone = "ok" | "bad" | "run" | "idle";

const dotTone: Record<TileDotTone, string> = {
  ok: "var(--color-state-done)",
  bad: "var(--color-state-err)",
  run: "var(--color-state-think)",
  idle: "var(--color-state-idle)",
};

export interface TileDotProps {
  tone: TileDotTone;
  /** Differs by shape as well as colour: solid, hollow ring, dashed ring, or a faint fill. */
  shape?: TileDotShape;
  /** Sky pulse for a live state. */
  pulse?: boolean;
  /** Accessible name; without it the dot is decorative. */
  label?: string;
}

/** The 9px status dot of a tile's bottom row. */
export function TileDot({ tone, shape = "solid", pulse = false, label }: TileDotProps) {
  const color = dotTone[tone];
  return (
    <span
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn(
        "box-border inline-block size-[9px] flex-none rounded-full",
        pulse && "animate-pulse motion-reduce:animate-none",
        shape === "hollow" && "border-[1.5px] border-solid",
        shape === "dashed" && "border-[1.5px] border-dashed",
      )}
      data-shape={shape}
      data-testid={TileGridTestId.Dot}
      role={label ? "img" : undefined}
      style={{
        background:
          shape === "hollow" || shape === "dashed"
            ? "transparent"
            : shape === "faint"
              ? "color-mix(in srgb, var(--color-ink) 15%, transparent)"
              : color,
        borderColor: shape === "hollow" || shape === "dashed" ? color : undefined,
      }}
      title={label}
    />
  );
}

export interface TileProps {
  /** Project / entity mark (logo or monogram) shown before the title. */
  logo?: ReactNode;
  /** Leading status glyph of the bottom row (a `TileDot`). */
  lead?: ReactNode;
  /** Status word next to the dot in the bottom row. */
  statusLabel?: string;
  title: string;
  /** Mono second line (branch). */
  sub?: ReactNode;
  /** Error: the whole tile takes a rose tint. */
  alert?: boolean;
  /** Unique row key (`data-rk`) — keyboard navigation and the sheet anchor use it. */
  rowKey?: string;
  selected?: boolean;
  onClick?: () => void;
}

/** One tile: mark + title over a mono branch, then a hairline-separated status row. A button when clickable. */
export function Tile({
  logo,
  lead,
  statusLabel,
  title,
  sub,
  alert = false,
  rowKey,
  selected = false,
  onClick,
}: TileProps) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      aria-pressed={onClick ? selected : undefined}
      className={cn(
        "flex w-full min-w-0 flex-col gap-[12px] rounded-[10px] border border-solid p-[14px] text-left",
        alert
          ? "border-[color-mix(in_srgb,var(--color-state-err)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-state-err)_8%,transparent)]"
          : "border-line-2 bg-panel-2",
        onClick && cn("cursor-pointer appearance-none", focusRingInset),
        selected && "ring-2 ring-inset ring-accent",
      )}
      data-alert={alert || undefined}
      data-rk={rowKey}
      data-testid={TileGridTestId.Tile}
      onClick={onClick}
      type={onClick ? "button" : undefined}
    >
      <span className="flex min-w-0 items-center gap-[9px]">
        {logo ? <span className="flex flex-none">{logo}</span> : null}
        <span className="min-w-0 text-[12.5px] leading-[1.25] font-medium text-ink">
          <span className="block" data-testid={TileGridTestId.Title}>
            {title}
          </span>
          {sub ? (
            <span
              className={cn(
                "block font-mono text-[10.5px] font-normal",
                alert ? "text-[var(--color-state-err)]" : "text-ink-3",
              )}
              data-testid={TileGridTestId.Sub}
            >
              {sub}
            </span>
          ) : null}
        </span>
      </span>
      {lead || statusLabel ? (
        <span
          className={cn(
            "flex items-center gap-[7px] border-t border-solid border-line pt-[10px] text-[11.5px]",
            alert ? "text-[var(--color-state-err)]" : "text-ink-2",
          )}
        >
          {lead}
          {statusLabel ? <span data-testid={TileGridTestId.Status}>{statusLabel}</span> : null}
        </span>
      ) : null}
    </Tag>
  );
}
