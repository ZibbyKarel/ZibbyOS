import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { Icon, type IconName } from "../Icon/Icon";

export enum LauncherTileTestId {
  Grid = "launcher-grid",
  Root = "launcher-tile-root",
  Icon = "launcher-tile-icon",
  Label = "launcher-tile-label",
  Order = "launcher-tile-order",
}

/** Tile shape = target kind: page rounded square, workflow dashed rounded square, agent circle. */
export type LauncherTileShape = "page" | "workflow" | "agent";

const SHAPE_CLASS: Record<LauncherTileShape, string> = {
  page: "rounded-[10px] border-line-2 bg-panel-2",
  workflow: "rounded-[10px] border-dashed border-line-2 bg-transparent",
  agent: "rounded-full border-line-2 bg-panel-2",
};

export interface LauncherGridProps {
  children?: React.ReactNode;
}

/** Launcher species: auto-fill columns (min 92px) of tiles. */
export function LauncherGrid({ children }: LauncherGridProps) {
  return (
    <div
      className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-[6px] px-[6px] py-[2px]"
      data-testid={LauncherTileTestId.Grid}
    >
      {children}
    </div>
  );
}

export interface LauncherTileProps {
  icon: IconName;
  label: string;
  /** Extra accessible/tooltip text (e.g. the pin's kind). */
  title?: string;
  /** Unique row key (`data-rk`). */
  rowKey?: string;
  /** Tile shape (target kind). Default `page`. */
  shape?: LauncherTileShape;
  /** Pin order number, shown top-right on hover. */
  order?: number;
  onClick: () => void;
}

/** A 40px icon tile with its label underneath. */
export function LauncherTile({
  icon,
  label,
  title,
  rowKey,
  shape = "page",
  order,
  onClick,
}: LauncherTileProps) {
  return (
    <button
      className={cn(
        "group relative flex min-w-0 cursor-pointer appearance-none flex-col items-center gap-[8px] rounded-[10px] px-[4px] pb-[10px] pt-[12px] text-center text-meta text-ink-2 hover:bg-panel-2 hover:text-ink",
        focusRing,
      )}
      data-rk={rowKey}
      data-testid={LauncherTileTestId.Root}
      onClick={onClick}
      title={title}
      type="button"
    >
      <span
        className={cn("grid size-[40px] place-items-center border text-ink", SHAPE_CLASS[shape])}
        data-testid={LauncherTileTestId.Icon}
      >
        <Icon name={icon} size="md" />
      </span>
      <span className="w-full truncate px-[4px]" data-testid={LauncherTileTestId.Label}>
        {label}
      </span>
      {order !== undefined ? (
        <span
          className="absolute right-[8px] top-[6px] font-mono text-[10px] text-ink-3 opacity-0 group-hover:opacity-100"
          data-testid={LauncherTileTestId.Order}
        >
          {order}
        </span>
      ) : null}
    </button>
  );
}
