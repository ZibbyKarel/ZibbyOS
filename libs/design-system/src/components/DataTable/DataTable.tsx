import type { ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { focusRingInset } from "../../utils/focus";
import { Typography } from "../Typography/Typography";

/** Sealed column-width scale (no raw px in the public prop) — `flex` columns
 * share the row's remaining width, the rest are fixed px internally via a
 * `<colgroup>` (real `<table>` layout, not a CSS-grid impersonation). */
export type ColumnWidth = "xs" | "sm" | "md" | "lg" | "xl" | "flex";

const columnWidthPx: Record<Exclude<ColumnWidth, "flex">, number> = {
  xs: 56,
  sm: 84,
  md: 110,
  lg: 150,
  xl: 200,
};

export interface DataTableColumn<T> {
  key: string;
  label: string;
  width: ColumnWidth;
  align?: "left" | "center" | "right";
  render?: (row: T) => ReactNode;
  /** The header becomes a sort button (needs `onSortChange` on the table). */
  sortable?: boolean;
  /**
   * A secondary column dropped below `md` (phone). Once any column hides (or the table
   * has a single column), it fits the screen instead of scrolling sideways. Never on the first column (it
   * carries the row link).
   */
  hideOnPhone?: boolean;
}

/** The table's current sort — controlled; the caller sorts `rows` (or the server does). */
export interface DataTableSort {
  key: string;
  dir: "asc" | "desc";
}

export enum DataTableTestId {
  Root = "data-table-root",
  Header = "data-table-header",
  /** Each header cell is suffixed with its column `key`. */
  HeaderCell = "data-table-header-cell",
  Body = "data-table-body",
  /** Each row is suffixed with its `getRowKey(row)` value. */
  Row = "data-table-row",
  /** Each cell is suffixed with `${rowKey}-${columnKey}`. */
  Cell = "data-table-cell",
  Empty = "data-table-empty",
  Loading = "data-table-loading",
  RowLink = "data-table-row-link",
  /** A sortable header's button, suffixed with its column `key`. */
  SortButton = "data-table-sort-button",
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  getRowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  rowHref?: (row: T) => string;
  /** Message rendered in place of rows when `rows` is empty. */
  empty?: ReactNode;
  loading?: boolean;
  stickyHeader?: boolean;
  /** Current sort, marked on its header (`aria-sort`) with an arrow. */
  sort?: DataTableSort;
  /** A sortable header was clicked — the caller decides the next direction. */
  onSortChange?: (key: string) => void;
  /** Nesting level of a row (0 = top); indents its first cell — e.g. stacked PRs. */
  getRowDepth?: (row: T) => number;
  ref?: Ref<HTMLTableElement>;
}

/** Indent per nesting level of a row's first cell (`getRowDepth`), capped at 4 levels. */
const depthPad = ["", "pl-[34px]", "pl-[54px]", "pl-[74px]", "pl-[94px]"] as const;

const alignClass: Record<NonNullable<DataTableColumn<unknown>["align"]>, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

function defaultCell<T>(row: T, key: string): ReactNode {
  const value = (row as Record<string, unknown>)[key];
  return value === undefined || value === null ? "" : String(value);
}

/**
 * The generic hairline data table (DS.md §8's Table / list) — a real
 * `<table>` (a `<colgroup>` drives the sealed per-column widths, not a
 * CSS-grid stand-in) with a sentence-case meta header row over `--line`-divided
 * rows. A row is keyboard-activatable (`Enter`/`Space`) when `onRowClick` is
 * given, or a real stretched `<a>` (natively focusable/activatable) when
 * `rowHref` is given.
 */
export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  onRowClick,
  rowHref,
  empty,
  loading,
  stickyHeader,
  sort,
  onSortChange,
  getRowDepth,
  ref,
}: DataTableProps<T>) {
  // On a phone the columns keep a readable width and the table scrolls sideways in
  // its own box instead of squeezing every cell to a word per line — unless secondary
  // columns hide there (`hideOnPhone`) or there is only one, then it fits the screen.
  const fitsPhone = columns.length === 1 || columns.some((col) => col.hideOnPhone);
  const phoneHidden = (col: DataTableColumn<T>) => col.hideOnPhone && "max-md:hidden";
  return (
    <div className="max-md:overflow-x-auto">
      <table
        className={cn(
          "w-full table-fixed border-collapse bg-transparent",
          !fitsPhone && "max-md:min-w-[640px]",
        )}
        data-testid={DataTableTestId.Root}
        ref={ref}
      >
        <colgroup>
          {columns.map((col) => (
            <col
              className={phoneHidden(col) || undefined}
              key={col.key}
              style={col.width === "flex" ? undefined : { width: columnWidthPx[col.width] }}
            />
          ))}
        </colgroup>
        <thead
          className={cn(stickyHeader && "sticky top-0 z-10 bg-panel")}
          data-testid={DataTableTestId.Header}
        >
          <tr className="border-b border-border">
            {columns.map((col) => {
              const sortable = col.sortable && onSortChange;
              const active = sort?.key === col.key ? sort.dir : undefined;
              return (
                <th
                  aria-sort={
                    sortable
                      ? active === "asc"
                        ? "ascending"
                        : active === "desc"
                          ? "descending"
                          : "none"
                      : undefined
                  }
                  className={cn(
                    "px-[14px] py-[8px] text-meta font-medium text-ink-3",
                    alignClass[col.align ?? "left"],
                    phoneHidden(col),
                  )}
                  data-testid={`${DataTableTestId.HeaderCell}-${col.key}`}
                  key={col.key}
                  scope="col"
                >
                  {sortable ? (
                    <button
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-[4px] hover:text-ink",
                        active && "text-ink",
                      )}
                      data-testid={`${DataTableTestId.SortButton}-${col.key}`}
                      onClick={() => onSortChange(col.key)}
                      type="button"
                    >
                      {col.label}
                      <span aria-hidden="true">
                        {active === "asc" ? "↑" : active === "desc" ? "↓" : "↕"}
                      </span>
                    </button>
                  ) : (
                    col.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody data-testid={DataTableTestId.Body}>
          {loading ? (
            <tr>
              <td colSpan={columns.length}>
                <div className="px-[14px] py-[14px]" data-testid={DataTableTestId.Loading}>
                  <Typography type="bodySm" variant="secondary">
                    Loading…
                  </Typography>
                </div>
              </td>
            </tr>
          ) : rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length}>
                <div className="px-[14px] py-[14px]" data-testid={DataTableTestId.Empty}>
                  {typeof empty === "string" ? (
                    <Typography type="bodySm" variant="secondary">
                      {empty}
                    </Typography>
                  ) : (
                    empty
                  )}
                </div>
              </td>
            </tr>
          ) : (
            rows.map((row) => {
              const rowKey = getRowKey(row);
              const href = rowHref?.(row);
              const clickable = Boolean(onRowClick) && !href;
              const depth = Math.min(getRowDepth?.(row) ?? 0, depthPad.length - 1);
              return (
                <tr
                  className={cn(
                    "border-b border-border last:border-b-0",
                    (clickable || href) &&
                      cn("relative cursor-pointer hover:bg-ink/[0.03]", focusRingInset),
                  )}
                  data-testid={`${DataTableTestId.Row}-${rowKey}`}
                  key={rowKey}
                  onClick={clickable ? () => onRowClick?.(row) : undefined}
                  onKeyDown={
                    clickable
                      ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onRowClick?.(row);
                          }
                        }
                      : undefined
                  }
                  role={clickable ? "button" : undefined}
                  tabIndex={clickable ? 0 : undefined}
                >
                  {columns.map((col, i) => (
                    <td
                      className={cn(
                        "relative min-w-0 px-[14px] py-[10px] text-body text-ink",
                        alignClass[col.align ?? "left"],
                        i === 0 && depth > 0 && depthPad[depth],
                        phoneHidden(col),
                      )}
                      data-depth={i === 0 && depth > 0 ? depth : undefined}
                      data-testid={`${DataTableTestId.Cell}-${rowKey}-${col.key}`}
                      key={col.key}
                    >
                      {i === 0 && href && (
                        <a
                          aria-label={rowKey}
                          className="absolute inset-0"
                          data-testid={DataTableTestId.RowLink}
                          href={href}
                        />
                      )}
                      {col.render ? col.render(row) : defaultCell(row, col.key)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
