import type { ReactNode } from "react";
import { normalizeToneLike } from "../../stateTone";
import type { IconName } from "../Icon/Icon";
import { IconTile, type IconTileSize } from "../IconTile/IconTile";
import { type DotTone, StatusDot } from "../StatusDot/StatusDot";
import { Typography } from "../Typography/Typography";

export enum AgentBadgeTestId {
  Root = "agent-badge-root",
  /** The state dot in the tile's corner — present only when `state` is set. */
  State = "agent-badge-state",
  Label = "agent-badge-label",
}

export interface AgentBadgeProps {
  /** Agent symbol — a DS icon name (agent glyph → department icon → `bot`). */
  glyph?: IconName;
  /** Run state — a round dot in the tile's corner. Omit for none. */
  state?: DotTone;
  /** Name shown beside the tile. */
  label?: ReactNode;
  size?: IconTileSize;
  /** Let the state dot animate (live run). */
  pulse?: boolean;
}

/**
 * The agent symbol: a neutral avatar tile (no department colour — colour is state
 * only) with the glyph, and the run state as a round dot in its corner.
 */
export function AgentBadge({
  glyph = "bot",
  state,
  label,
  size = "sm",
  pulse = false,
}: AgentBadgeProps) {
  const tone = state && normalizeToneLike(state);
  return (
    <span className="inline-flex min-w-0 items-center gap-2" data-testid={AgentBadgeTestId.Root}>
      <span className="relative inline-flex shrink-0">
        <IconTile glyph={glyph} size={size} tone="neutral" />
        {tone && (
          <span
            className="absolute -right-[3px] -bottom-[3px] flex rounded-full bg-panel p-[2px]"
            data-state={tone}
            data-testid={AgentBadgeTestId.State}
          >
            <StatusDot pulse={pulse} size="75" tone={tone} />
          </span>
        )}
      </span>
      {label != null && (
        <Typography truncate data-testid={AgentBadgeTestId.Label} type="text">
          {label}
        </Typography>
      )}
    </span>
  );
}
