import type { HTMLAttributes, ReactNode, Ref } from "react";
import { IconTile } from "../IconTile/IconTile";
import type { IconName } from "../Icon/Icon";
import { StatusDot } from "../StatusDot/StatusDot";

export enum EmptyStateTestId {
  Root = "empty-state-root",
  Title = "empty-state-title",
  Body = "empty-state-body",
  Action = "empty-state-action",
  Icon = "empty-state-icon",
  Spinner = "empty-state-spinner",
}

/** `neutral` = nothing here, `ok` = all clear (emerald), `error` = it did not load (rose), `busy` = still loading (spinner, inline only). */
export type EmptyStateTone = "neutral" | "ok" | "error" | "busy";

const tileTone = { neutral: "neutral", ok: "ok", error: "bad", busy: "neutral" } as const;
const dotTone = { neutral: "idle", ok: "done", error: "error", busy: "idle" } as const;

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  title: string;
  body?: string;
  /** A `Button` (or similar) the caller renders — EmptyState only positions it. */
  action?: ReactNode;
  /** Optional glyph in a tile above the title (`page` size only). */
  icon?: IconName;
  /**
   * `page` (default): centred column for a whole page or panel.
   * `inline`: one 44px row for a state inside a card — dot + sentence + optional small action.
   */
  size?: "page" | "inline";
  tone?: EmptyStateTone;
  ref?: Ref<HTMLDivElement>;
}

/**
 * The one "nothing here / didn't load / loading" surface. No frame of its own — it sits
 * inside whatever card or page holds it. `page`: 44px tile, 18/600 title, ink-2 sentence,
 * one actions row. `inline`: a single row for card bodies.
 */
export function EmptyState({
  title,
  body,
  action,
  icon,
  size = "page",
  tone = "neutral",
  ref,
  ...rest
}: EmptyStateProps) {
  if (size === "inline") {
    return (
      <div
        className="flex min-h-[44px] min-w-0 items-center gap-[10px] px-[14px] text-[13px] text-ink-2"
        data-testid={EmptyStateTestId.Root}
        ref={ref}
        {...rest}
      >
        {tone === "busy" ? (
          <span
            aria-hidden
            className="block size-3 shrink-0 animate-spinner rounded-full border-[1.5px] border-ink-2/30 border-t-ink-2 motion-reduce:animate-none"
            data-testid={EmptyStateTestId.Spinner}
          />
        ) : (
          <StatusDot size="75" tone={dotTone[tone]} />
        )}
        <span className="min-w-0 flex-1 truncate">
          <span data-testid={EmptyStateTestId.Title}>{title}</span>
          {body ? (
            <span className="text-ink-3" data-testid={EmptyStateTestId.Body}>
              {" "}
              {body}
            </span>
          ) : null}
        </span>
        {action ? (
          <div className="shrink-0" data-testid={EmptyStateTestId.Action}>
            {action}
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div
      className="flex flex-col items-center px-6 py-14 text-center"
      data-testid={EmptyStateTestId.Root}
      ref={ref}
      {...rest}
    >
      {icon ? (
        <span className="mb-4 block" data-testid={EmptyStateTestId.Icon}>
          <IconTile glyph={icon} radius="default" size="lg" tone={tileTone[tone]} />
        </span>
      ) : null}
      <h3
        className="text-[18px] font-semibold leading-[1.3] tracking-[-0.02em] text-ink"
        data-testid={EmptyStateTestId.Title}
      >
        {title}
      </h3>
      {body ? (
        <p
          className="mt-1.5 max-w-[440px] text-[13.5px] leading-[1.55] text-ink-2"
          data-testid={EmptyStateTestId.Body}
        >
          {body}
        </p>
      ) : null}
      {action ? (
        <div
          className="mt-5 flex flex-wrap items-center justify-center gap-2"
          data-testid={EmptyStateTestId.Action}
        >
          {action}
        </div>
      ) : null}
    </div>
  );
}
