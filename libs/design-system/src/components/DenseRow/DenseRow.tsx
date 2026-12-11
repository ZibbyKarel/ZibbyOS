import type { ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";

export enum DenseRowTestId {
  List = "dense-row-list",
  Root = "dense-row-root",
  Lead = "dense-row-lead",
  Title = "dense-row-title",
  Cell = "dense-row-cell",
  Trailing = "dense-row-trailing",
}

export interface DenseRowListProps {
  children: ReactNode;
  /** A live list (a log) announces new rows politely; `off` while paused. */
  "aria-live"?: "polite" | "off";
  "aria-label"?: string;
  ref?: Ref<HTMLUListElement>;
}

/** Bordered list frame for {@link DenseRow}s (design `.rg-list`). */
export function DenseRowList({ children, ref, ...aria }: DenseRowListProps) {
  return (
    <ul
      {...aria}
      className="m-0 list-none divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-panel p-0"
      data-testid={DenseRowTestId.List}
      ref={ref}
    >
      {children}
    </ul>
  );
}

/** Row tint: `selected` the open row (neutral), `focus` the row a deep link points to (rose). */
export type DenseRowTint = "selected" | "focus";

const tintClass: Record<DenseRowTint, string> = {
  selected: "bg-ink/[0.06] shadow-[inset_0_0_0_1px_var(--color-line-2)]",
  focus: "bg-bad/[0.08]",
};

export interface DenseRowProps {
  /** A mono time column before the dot (log rows, design `.al-r`); such a row takes no `cells`. */
  lead?: ReactNode;
  tint?: DenseRowTint;
  /** Leading status dot. */
  dot?: ReactNode;
  title: string;
  /** Faint second line under the title (e.g. a description). */
  hint?: string;
  /** Called when the title is activated (opens the detail). */
  onOpen?: () => void;
  /** Middle cells (e.g. schedule, last fired); the first is the wider one. */
  cells?: ReactNode[];
  /** Right end: switch, quick actions. */
  trailing?: ReactNode;
  testId?: string;
  ref?: Ref<HTMLLIElement>;
}

/** One dense list row (design `.au-r`): dot, name, two mono cells and a trailing control; stacks on a phone.
 * With `lead` it is a log row: time, dot, sentence + hint line, trailing. */
export function DenseRow({
  lead,
  tint,
  dot,
  title,
  hint,
  onOpen,
  cells,
  trailing,
  testId,
  ref,
}: DenseRowProps) {
  return (
    <li
      className={cn(
        "grid items-center gap-x-[14px] gap-y-[4px] px-[16px] py-[11px] text-[13px]",
        lead !== undefined
          ? "grid-cols-[62px_10px_minmax(0,1fr)_auto] transition-colors hover:bg-ink/[0.035]"
          : "grid-cols-[10px_minmax(0,1fr)_auto] md:grid-cols-[10px_minmax(0,1fr)_220px_150px_auto]",
        tint && tintClass[tint],
      )}
      data-testid={testId ?? DenseRowTestId.Root}
      ref={ref}
    >
      {lead !== undefined && (
        <span
          className="self-start pt-[1px] font-mono text-[12px] text-ink-3 tabular-nums"
          data-testid={DenseRowTestId.Lead}
        >
          {lead}
        </span>
      )}
      <span className={cn("grid place-items-center", lead !== undefined && "self-start pt-[5px]")}>
        {dot}
      </span>
      <span className="min-w-0 font-medium text-ink" data-testid={DenseRowTestId.Title}>
        {onOpen ? (
          <button
            className="max-w-full cursor-pointer truncate border-0 bg-transparent p-0 text-left font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-accent"
            onClick={onOpen}
            type="button"
          >
            {title}
          </button>
        ) : (
          <span className="block truncate">{title}</span>
        )}
        {hint && (
          <span className="block truncate text-[11.5px] font-normal text-ink-3">{hint}</span>
        )}
      </span>
      {cells?.map((c, i) => (
        <span
          className="col-start-2 min-w-0 text-[12.5px] text-ink-2 md:col-start-auto"
          data-testid={DenseRowTestId.Cell}
          key={i}
        >
          {c}
        </span>
      ))}
      {trailing && (
        <span
          className={cn(
            "flex items-center justify-end gap-[8px]",
            lead === undefined && "col-start-3 row-start-1 md:col-start-auto md:row-start-auto",
          )}
          data-testid={DenseRowTestId.Trailing}
        >
          {trailing}
        </span>
      )}
    </li>
  );
}
