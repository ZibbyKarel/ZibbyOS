import { Children, type HTMLAttributes, type Ref } from "react";
import { type StateTone, normalizeToneLike } from "../../stateTone";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";
import { Icon } from "../Icon/Icon";
import { type DotTone, StatusDot } from "../StatusDot/StatusDot";

/** Chip tones mirror the status palette so the optional dot stays in sync. */
export type ChipTone = DotTone;

// Keyed by the canonical `StateTone` (+ `wait`) — legacy classes reused where the
// color is identical (LEGACY_TONE_MAP). See `Chip()` for the resolve step.
// Bridge `.chip` + state variants: tinted fill, no border. Amber text uses `accent-fg`.
const toneClass: Record<StateTone | "wait", string> = {
  done: "text-ok bg-ok/[0.09]",
  working: "text-run bg-run/10",
  blocked: "text-accent-fg bg-warn/[0.12]",
  wait: "text-accent-fg bg-warn/[0.12]",
  error: "text-bad bg-bad/10",
  idle: "text-ink-2 bg-ink/[0.045]",
  thinking: "text-state-think bg-state-think/10",
};

export enum ChipTestId {
  Root = "chip-root",
  Dot = "chip-dot",
  Close = "chip-close",
}

export interface ChipProps extends Omit<HTMLAttributes<HTMLSpanElement>, "className"> {
  tone?: ChipTone;
  /** Show a leading status dot. */
  dot?: boolean;
  /** Live — the dot glows and pulses (only meaningful with `dot`). */
  pulse?: boolean;
  /** Show a trailing close (✕) button. Fires {@link ChipProps.onClose} on click. */
  closable?: boolean;
  /** Called when the close button is clicked (only meaningful with `closable`). */
  onClose?: () => void;
  /** Accessible name for the close button (icon-only). Defaults to "Remove". */
  closeLabel?: string;
  /** Never wider than its container: a text child ends in an ellipsis and gets it as `title`. */
  truncate?: boolean;
  ref?: Ref<HTMLSpanElement>;
}

/**
 * Status chip (Bridge `.chip`) — a 20px, state-tinted label, optionally led by
 * a status dot. The "color = state" half of the badge
 * family (the angular {@link Tag} is the "shape = category" half).
 */
export function Chip({
  tone = "idle",
  dot = false,
  pulse = false,
  closable = false,
  onClose,
  closeLabel = "Remove",
  truncate = false,
  children,
  ref,
  ...props
}: ChipProps) {
  const resolvedTone = normalizeToneLike(tone);
  return (
    <span
      className={cn(
        "inline-flex h-[20px] items-center gap-[5px] rounded-sm",
        dot ? "pl-[6px]" : "pl-[7px]",
        closable ? "pr-1" : "pr-[7px]",
        "font-sans text-[11.5px] whitespace-nowrap",
        truncate && "max-w-full min-w-0",
        toneClass[resolvedTone],
      )}
      data-testid={ChipTestId.Root}
      ref={ref}
      {...props}
    >
      {dot && <StatusDot data-testid={ChipTestId.Dot} pulse={pulse} size="75" tone={tone} />}
      {truncate
        ? // Only the text is cut: an icon beside it stays a flex item of the chip.
          Children.map(children, (child) =>
            typeof child === "string" ? (
              <span className="truncate" title={child}>
                {child}
              </span>
            ) : (
              child
            ),
          )
        : children}
      {closable && (
        <button
          aria-label={closeLabel}
          className={cn(
            "-mr-0.5 inline-flex items-center justify-center rounded-full",
            "cursor-pointer opacity-70 transition-opacity duration-100 hover:opacity-100",
            focusRing,
          )}
          data-testid={ChipTestId.Close}
          // Removing a chip is a discrete action — don't let the click bubble to
          // an interactive ancestor (e.g. a multi-select trigger that opens a menu).
          onClick={(e) => {
            e.stopPropagation();
            onClose?.();
          }}
          type="button"
        >
          <Icon name="x" size="xs" stroke="medium" />
        </button>
      )}
    </span>
  );
}
