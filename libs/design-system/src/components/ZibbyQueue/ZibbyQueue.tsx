import type { ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";

export enum ZibbyQueueTestId {
  Root = "zibby-queue-root",
  Header = "zibby-queue-header",
  Row = "zibby-queue-row",
  Num = "zibby-queue-num",
  Status = "zibby-queue-status",
  Actions = "zibby-queue-actions",
}

export interface ZibbyQueueProps {
  /** Header line, e.g. "Queue · 2". */
  header: ReactNode;
  /** Accessible name of the group. */
  label: string;
  /** `ZibbyQueueRow`s. */
  children: ReactNode;
  "data-testid"?: string;
  ref?: Ref<HTMLDivElement>;
}

/** The queue card above the composer (`.q` + `.q-h`): a 30 px header over numbered rows. */
export function ZibbyQueue({
  header,
  label,
  children,
  "data-testid": testId = ZibbyQueueTestId.Root,
  ref,
}: ZibbyQueueProps) {
  return (
    <div
      aria-label={label}
      className="overflow-hidden rounded-[14px] border border-line-2 bg-panel"
      data-testid={testId}
      ref={ref}
      role="group"
    >
      <div
        className="flex h-[30px] items-center gap-2 border-b border-line pr-2.5 pl-3 text-[11.5px] text-ink-3"
        data-testid={ZibbyQueueTestId.Header}
      >
        {header}
      </div>
      {children}
    </div>
  );
}

export interface ZibbyQueueRowProps {
  /** 1-based position, shown in the number tile. */
  index: number;
  /** The queue is held and this row is the one waiting — amber wash and number. */
  held?: boolean;
  /** Small line under the text (e.g. "Held"). */
  status?: ReactNode;
  /** Trailing actions (resume, remove). */
  actions?: ReactNode;
  children: ReactNode;
  "data-testid"?: string;
}

/** One queued message (`.q-r`): number tile · text (+ status) · actions. 44 px min height. */
export function ZibbyQueueRow({
  index,
  held = false,
  status,
  actions,
  children,
  "data-testid": testId = ZibbyQueueTestId.Row,
}: ZibbyQueueRowProps) {
  return (
    <div
      className={cn(
        "grid min-h-[44px] grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-2.5 py-1.5 pr-1.5 pl-3 text-[13px]",
        "[&+&]:border-t [&+&]:border-line",
        held && "bg-gradient-to-r from-accent/10 to-transparent to-70%",
      )}
      data-held={held ? "true" : undefined}
      data-testid={testId}
    >
      <span
        className={cn(
          "grid h-[22px] w-[22px] place-items-center rounded-[6px] border font-mono text-[11px] font-medium",
          held
            ? "border-accent/45 bg-transparent text-accent-fg"
            : "border-line bg-panel-2 text-ink-3",
        )}
        data-testid={ZibbyQueueTestId.Num}
      >
        {index}
      </span>
      <span className="min-w-0">
        <span className={cn("block truncate", held ? "text-ink-2" : "text-ink")}>{children}</span>
        {status ? (
          <span
            className={cn(
              "mt-0.5 flex items-center gap-1.5 text-[11.5px]",
              held ? "text-accent-fg" : "text-ink-3",
            )}
            data-testid={ZibbyQueueTestId.Status}
          >
            {status}
          </span>
        ) : null}
      </span>
      {actions ? (
        <span className="flex items-center gap-0.5" data-testid={ZibbyQueueTestId.Actions}>
          {actions}
        </span>
      ) : null}
    </div>
  );
}
