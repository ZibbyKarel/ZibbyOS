import type { Ref } from "react";
import type { IconName } from "../../assets/icons";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { Icon } from "../Icon/Icon";

export enum ZibbyArtifactRailTestId {
  Root = "zibby-artifact-rail-root",
  Item = "zibby-artifact-rail-item",
}

export interface ZibbyArtifactRailItem {
  /** Stable key. */
  id: string;
  /** Primary line (truncated). */
  label: string;
  /** Muted second line, e.g. the kind or the target (truncated). */
  caption?: string;
  icon: IconName;
  onSelect: () => void;
  /** The item currently shown in the side panel. */
  active?: boolean;
}

export interface ZibbyArtifactRailProps {
  items: ZibbyArtifactRailItem[];
  /** Accessible name of the list and its visible heading. */
  label: string;
  "data-testid"?: string;
  ref?: Ref<HTMLElement>;
}

/** Scrollable column of pinned artifacts that fills the height it is given; each entry re-opens its artifact. */
export function ZibbyArtifactRail({
  items,
  label,
  "data-testid": testId = ZibbyArtifactRailTestId.Root,
  ref,
}: ZibbyArtifactRailProps) {
  return (
    <nav
      aria-label={label}
      className="flex h-full min-h-0 flex-col gap-2 rounded-xl border border-line bg-bar-2 p-2"
      data-testid={testId}
      ref={ref}
    >
      <span className="px-1.5 pt-1 text-[11px] font-semibold tracking-wide text-ink-3 uppercase">
        {label}
      </span>
      <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1 overflow-y-auto p-0">
        {items.map((item) => (
          <li key={item.id}>
            <button
              aria-current={item.active ? "true" : undefined}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-line/40",
                item.active && "bg-line/60",
                focusRing,
              )}
              data-testid={ZibbyArtifactRailTestId.Item}
              onClick={item.onSelect}
              type="button"
            >
              <Icon name={item.icon} size="sm" tone="faint" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] text-ink">{item.label}</span>
                {item.caption ? (
                  <span className="block truncate text-[11px] text-ink-3">{item.caption}</span>
                ) : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
