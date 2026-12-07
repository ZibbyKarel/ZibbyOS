import type { Ref } from "react";
import type { IconName } from "../../assets/icons";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import type { StateTone } from "../../stateTone";
import { Icon } from "../Icon/Icon";
import { StatusDot } from "../StatusDot/StatusDot";

export enum ZibbyArtifactRailTestId {
  Root = "zibby-artifact-rail-root",
  Item = "zibby-artifact-rail-item",
  Badge = "zibby-artifact-rail-badge",
  LiveDot = "zibby-artifact-rail-live-dot",
  Tooltip = "zibby-artifact-rail-tooltip",
}

export interface ZibbyArtifactRailItem {
  /** Stable key. */
  id: string;
  /** Primary line — the button's accessible name and the tooltip title. */
  label: string;
  /** Muted second line in the tooltip, e.g. the kind or the target. */
  caption?: string;
  icon: IconName;
  onSelect: () => void;
  /** The item currently shown in the side panel. */
  active?: boolean;
  /** Count shown as an amber badge; hidden at 0. */
  badge?: number;
  /** Live state dot bottom-right; pulses only for living tones (working / blocked). */
  tone?: StateTone;
}

export interface ZibbyArtifactRailProps {
  items: ZibbyArtifactRailItem[];
  /** Accessible name of the list. */
  label: string;
  "data-testid"?: string;
  ref?: Ref<HTMLElement>;
}

/** 52 px icon strip (ponytail: no scroll — overflow would clip the tooltips and active edge; portal them if the pinned count ever outgrows the height) of pinned artifacts that fills the height it is given; each entry re-opens its artifact. */
export function ZibbyArtifactRail({
  items,
  label,
  "data-testid": testId = ZibbyArtifactRailTestId.Root,
  ref,
}: ZibbyArtifactRailProps) {
  return (
    <nav
      aria-label={label}
      className="flex h-full min-h-0 w-[52px] flex-col items-center border-l border-line bg-panel py-3"
      data-testid={testId}
      ref={ref}
    >
      <ul className="m-0 flex min-h-0 w-full flex-1 list-none flex-col items-center gap-1 p-0">
        {items.map((item) => (
          <li className="group relative" key={item.id}>
            <button
              aria-current={item.active ? "true" : undefined}
              aria-label={item.label}
              className={cn(
                "relative grid size-9 place-items-center rounded-lg text-ink-3 hover:bg-panel-2 hover:text-ink",
                item.active &&
                  "bg-panel-2 text-ink shadow-[inset_0_0_0_1px_var(--color-line-2)] after:absolute after:inset-y-[9px] after:-right-2 after:w-0.5 after:rounded-sm after:bg-ink",
                focusRing,
              )}
              data-testid={ZibbyArtifactRailTestId.Item}
              onClick={item.onSelect}
              type="button"
            >
              <Icon name={item.icon} size="sm" tone="faint" />
              {item.badge ? (
                <span
                  className="absolute top-0.5 right-0.5 h-[15px] min-w-[15px] rounded-lg bg-accent px-1 text-center font-mono text-[9.5px] leading-[15px] font-bold text-accent-contrast shadow-[0_0_0_2px_var(--color-panel)]"
                  data-testid={ZibbyArtifactRailTestId.Badge}
                >
                  {item.badge}
                </span>
              ) : null}
              {item.tone ? (
                <span
                  className="absolute right-1.5 bottom-1.5 rounded-full shadow-[0_0_0_2px_var(--color-panel)]"
                  data-testid={ZibbyArtifactRailTestId.LiveDot}
                >
                  <StatusDot pulse size="75" tone={item.tone} />
                </span>
              ) : null}
            </button>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-[46px] z-10 flex -translate-y-1/2 items-center gap-2 rounded-lg bg-ink px-[9px] py-1.5 text-xs whitespace-nowrap text-on-ink opacity-0 shadow-lg group-focus-within:opacity-100 group-hover:opacity-100"
              data-testid={ZibbyArtifactRailTestId.Tooltip}
            >
              {item.label}
              {item.caption ? <span className="opacity-60">{item.caption}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </nav>
  );
}
