import type { ReactNode } from "react";
import { cn } from "../../utils/cn";
import { Checkbox } from "../Checkbox/Checkbox";

export enum PaperSheetTestId {
  Root = "paper-sheet-root",
  Line = "paper-sheet-line",
  Text = "paper-sheet-text",
  Mention = "paper-sheet-mention",
  Action = "paper-sheet-action",
  Add = "paper-sheet-add",
}

export interface PaperSheetProps {
  children?: ReactNode;
}

/** Paper species surface. The ruled 36px lines + margin line are drawn by the widget frame's paper tier. */
export function PaperSheet({ children }: PaperSheetProps) {
  return (
    <div className="flex min-h-full flex-col" data-testid={PaperSheetTestId.Root}>
      {children}
    </div>
  );
}

/** `@agent`, `#scope`, `/skill` tokens. */
const MENTION = /((?<![\p{L}\p{N}])[@#/][\p{L}\p{N}_-]+)/u;

export interface PaperLineProps {
  text: string;
  /** Accessible name of the checkbox. */
  checkLabel: string;
  onCheck: () => void;
  /** Done: the box is ticked and the text muted and struck through. */
  checked?: boolean;
  /** Always-visible trailing meta (age, source link). */
  meta?: ReactNode;
  /** Trailing controls, revealed on hover / focus. */
  action?: ReactNode;
  /** Unique row key (`data-rk`). */
  rowKey?: string;
}

/** One ruled line: checkbox, text with `@ # /` tokens as chips, meta, hover actions. */
export function PaperLine({
  text,
  checkLabel,
  onCheck,
  checked = false,
  meta,
  action,
  rowKey,
}: PaperLineProps) {
  return (
    <div
      className="group flex min-h-[36px] items-center gap-[12px] pl-[14px] pr-[10px]"
      data-rk={rowKey}
      data-testid={PaperSheetTestId.Line}
    >
      <span className="grid w-[22px] flex-none place-items-center">
        <Checkbox checked={checked} label={checkLabel} onChange={onCheck} size="sm" />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate pl-[6px] text-body",
          checked ? "text-ink-3 line-through" : "text-ink",
        )}
        data-testid={PaperSheetTestId.Text}
      >
        {text.split(MENTION).map((part, i) =>
          i % 2 === 1 ? (
            <span
              className="inline-flex h-[20px] items-center gap-[3px] rounded-[5px] bg-[color-mix(in_srgb,var(--color-ink)_7%,transparent)] px-[6px] align-[1px] text-[12px] font-medium text-ink"
              data-testid={PaperSheetTestId.Mention}
              key={i}
            >
              <span className="font-mono text-[11px] font-normal text-ink-3">
                {part.slice(0, 1)}
              </span>
              {part.slice(1)}
            </span>
          ) : (
            part
          ),
        )}
      </span>
      {meta ? <span className="flex flex-none items-center gap-[2px]">{meta}</span> : null}
      {action ? (
        <span
          className="flex flex-none gap-[1px] opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
          data-testid={PaperSheetTestId.Action}
        >
          {action}
        </span>
      ) : null}
    </div>
  );
}

export interface PaperAddProps {
  children?: ReactNode;
}

/** The inline add row at the end of the sheet (hosts the composer). */
export function PaperAdd({ children }: PaperAddProps) {
  return (
    <div className="mx-[10px] mb-[8px] mt-auto" data-testid={PaperSheetTestId.Add}>
      {children}
    </div>
  );
}
