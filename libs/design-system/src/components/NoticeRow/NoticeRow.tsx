import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import type { IconName } from "../Icon/Icon";
import { IconTile } from "../IconTile/IconTile";

export enum NoticeRowTestId {
  Root = "notice-row-root",
  Meta = "notice-row-meta",
  Actions = "notice-row-actions",
  Trailing = "notice-row-trailing",
}

/** Tile tint: `warn` amber (expiring / waits for you), `bad` rose (broken), `run` violet (in flight). */
export type NoticeRowTone = "warn" | "bad" | "run";

export interface NoticeRowProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "className" | "title"
> {
  tone: NoticeRowTone;
  icon: IconName;
  title: ReactNode;
  meta?: ReactNode;
  /** Rose meta line (the meta is an error message). */
  metaError?: boolean;
  /** Optional action row under the text. */
  actions?: ReactNode;
  /** Quiet trailing control (e.g. "mark as read"), shown on hover / focus, always on touch. */
  trailing?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

/** One notification row: 28px state-tinted tile, 13/500 title, 12 meta, optional actions. */
export function NoticeRow({
  tone,
  icon,
  title,
  meta,
  metaError = false,
  actions,
  trailing,
  ref,
  ...rest
}: NoticeRowProps) {
  return (
    <div
      className="group grid grid-cols-[28px_minmax(0,1fr)_auto] items-start gap-[10px] border-b border-line px-[18px] py-[10px] last:border-b-0"
      data-testid={NoticeRowTestId.Root}
      ref={ref}
      {...rest}
    >
      <IconTile glyph={icon} radius="default" size="snug" tone={tone} />
      <div className="flex min-w-0 flex-col gap-[2px]">
        <span className="text-[13px] font-medium leading-[1.4] text-ink">{title}</span>
        {meta ? (
          <span
            className={cn("text-[12px] leading-[1.4]", metaError ? "text-bad" : "text-ink-2")}
            data-testid={NoticeRowTestId.Meta}
          >
            {meta}
          </span>
        ) : null}
        {actions ? (
          <div
            className="mt-[6px] flex flex-wrap items-center gap-[8px]"
            data-testid={NoticeRowTestId.Actions}
          >
            {actions}
          </div>
        ) : null}
      </div>
      {trailing ? (
        <div
          className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100"
          data-testid={NoticeRowTestId.Trailing}
        >
          {trailing}
        </div>
      ) : (
        <span />
      )}
    </div>
  );
}
