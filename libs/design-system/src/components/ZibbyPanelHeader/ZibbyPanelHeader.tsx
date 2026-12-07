import type { ReactNode } from "react";
import { cn } from "../../utils/cn";
import type { IconName } from "../Icon/Icon";
import { IconTile } from "../IconTile/IconTile";
import { ZibbyIconButton } from "../ZibbyIconButton/ZibbyIconButton";

export enum ZibbyPanelHeaderTestId {
  Root = "zibby-panel-header-root",
  Kind = "zibby-panel-header-kind",
  Title = "zibby-panel-header-title",
  Meta = "zibby-panel-header-meta",
  Full = "zibby-panel-header-full",
  Close = "zibby-panel-header-close",
}

export interface ZibbyPanelHeaderProps {
  icon: IconName;
  /** Mono caps eyebrow, e.g. "Workflow · Delivery". */
  kind: string;
  /** Identifier shown after the kind, in its own (non-caps) case. */
  id?: string;
  title: ReactNode;
  /** Chips and text under the title (`.pn-row`). */
  meta?: ReactNode;
  /** Extra buttons before full / close. */
  actions?: ReactNode;
  /** Full-screen mode: widens the side padding and flips the toggle's `aria-pressed`. */
  full?: boolean;
  /** The full-screen toggle is rendered only when given. */
  onToggleFull?: () => void;
  fullLabel?: string;
  onClose: () => void;
  closeLabel?: string;
  /** Rendered under the meta row (tabs …). */
  children?: ReactNode;
  /** Id of the title element, for `aria-labelledby` on the panel. */
  titleId?: string;
}

/**
 * The shared header of every chat side panel (`.pn-h` in the design): icon tile, mono caps kind
 * line with the toggles at the far end, a 21 px title, then an optional meta row and extra slot.
 */
export function ZibbyPanelHeader({
  icon,
  kind,
  id,
  title,
  meta,
  actions,
  full = false,
  onToggleFull,
  fullLabel = "Full screen",
  onClose,
  closeLabel = "Close",
  children,
  titleId,
}: ZibbyPanelHeaderProps) {
  return (
    <header
      className={cn(
        "flex shrink-0 flex-col gap-3 pt-3.5",
        full ? "px-5" : "px-4",
        !children && "pb-3",
      )}
      data-testid={ZibbyPanelHeaderTestId.Root}
    >
      <div className="flex items-center gap-2.5">
        <IconTile glyph={icon} size="snug" />
        <span
          className="flex min-w-0 items-center gap-2 font-mono text-[11px] font-medium tracking-[0.04em] text-ink-3 uppercase"
          data-testid={ZibbyPanelHeaderTestId.Kind}
        >
          {kind}
          {id && <span className="min-w-0 truncate tracking-normal normal-case">{id}</span>}
        </span>
        <span className="flex-1" />
        {actions}
        {onToggleFull && (
          <ZibbyIconButton
            aria-pressed={full}
            data-testid={ZibbyPanelHeaderTestId.Full}
            icon={full ? "arrow" : "expand"}
            label={fullLabel}
            onClick={onToggleFull}
          />
        )}
        <ZibbyIconButton
          data-testid={ZibbyPanelHeaderTestId.Close}
          icon="x"
          label={closeLabel}
          onClick={onClose}
        />
      </div>
      <h3
        className="m-0 text-[21px] leading-[1.25] font-semibold tracking-[-0.025em] text-ink"
        data-testid={ZibbyPanelHeaderTestId.Title}
        id={titleId}
      >
        {title}
      </h3>
      {meta && (
        <div
          className="flex flex-wrap items-center gap-2 text-[12px] text-ink-3"
          data-testid={ZibbyPanelHeaderTestId.Meta}
        >
          {meta}
        </div>
      )}
      {children}
    </header>
  );
}

export interface ZibbyPanelFooterProps {
  children: ReactNode;
}

/** The 36 px status line closing a side panel (`.pn-f`). */
export function ZibbyPanelFooter({ children }: ZibbyPanelFooterProps) {
  return (
    <footer className="flex h-9 shrink-0 items-center gap-2 border-t border-line px-4 text-[12px] text-ink-3">
      {children}
    </footer>
  );
}
