import type { Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRing } from "../../utils/focus";

export enum OptionToggleTestId {
  Root = "option-toggle-root",
  /** Each option button is suffixed with its `id`, e.g. `option-toggle-option-auto`. */
  Option = "option-toggle-option",
}

/** `sm` — the 22 px segment of the Zibby footer (`.seg2`). */
export type OptionToggleSize = "sm" | "md" | "lg";
/** `primary` — the active segment wears the primary-button colours. */
export type OptionToggleIntent = "default" | "primary";

const sizeClass: Record<OptionToggleSize, string> = {
  sm: "h-[22px] px-[9px] text-[11.5px] !rounded-[6px]",
  md: "px-[10px] py-[4px] text-[12px]",
  lg: "px-5 py-2 text-[13px]",
};
const activeClass: Record<OptionToggleIntent, string> = {
  default: "bg-raised text-ink",
  primary: "border border-accent bg-accent text-accent-contrast",
};

export interface OptionToggleOption<T extends string = string> {
  id: T;
  label: string;
}

export interface OptionToggleProps<T extends string = string> {
  options: OptionToggleOption<T>[];
  /** The selected option `id`. */
  value: T;
  /** Omit to render a read-only display of the current value (e.g. a resolved
   *  setting annotated on a detail page vs. the editor's live control). */
  onChange?: (value: T) => void;
  /** Accessible label for the group. */
  ariaLabel?: string;
  size?: OptionToggleSize;
  intent?: OptionToggleIntent;
  ref?: Ref<HTMLDivElement>;
}

/**
 * A compact pick-one pill (e.g. a gate's `Auto` ⇄ `Ask` ⇄ `Silent`) — the same
 * visual editable or read-only. Shares the segmented-control look (rounded frame,
 * raised active segment). Each option is an independently-focusable toggle
 * button (mirroring `ButtonGroup`'s `aria-pressed` pattern), not a
 * roving-tabindex radiogroup.
 */
export function OptionToggle<T extends string = string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = "md",
  intent = "default",
  ref,
}: OptionToggleProps<T>) {
  const readOnly = !onChange;
  return (
    <div
      aria-label={ariaLabel}
      className={cn(
        "inline-flex w-fit border border-line",
        size === "sm"
          ? "gap-0 rounded-lg bg-panel-2 p-0.5"
          : "gap-0.5 rounded-[9px] bg-panel p-[3px]",
      )}
      data-testid={OptionToggleTestId.Root}
      ref={ref}
      role="group"
    >
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            aria-disabled={readOnly || undefined}
            aria-pressed={readOnly ? undefined : active}
            className={cn(
              "rounded-sm font-sans font-medium transition-colors motion-reduce:transition-none",
              sizeClass[size],
              !(active && intent === "primary") && "border-none",
              !readOnly && focusRing,
              active
                ? cn(
                    activeClass[intent],
                    size === "sm" &&
                      intent === "default" &&
                      "!bg-panel shadow-[var(--shadow-card)]",
                  )
                : "bg-transparent text-ink-3",
              !readOnly && !active && "cursor-pointer hover:text-ink",
              readOnly && "cursor-default",
            )}
            data-testid={`${OptionToggleTestId.Option}-${o.id}`}
            disabled={readOnly}
            key={o.id}
            onClick={() => onChange?.(o.id)}
            type="button"
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
