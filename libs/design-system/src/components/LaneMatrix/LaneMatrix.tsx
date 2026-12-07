import type { ReactNode, Ref } from "react";
import { cn } from "../../utils/cn";
import { autonomyLevelTextClass } from "../AutonomyLevelLabel/AutonomyLevelLabel";

export enum LaneMatrixTestId {
  Root = "lane-matrix-root",
  /** Each column header is suffixed with its `key`. */
  Head = "lane-matrix-head",
  /** Each row is suffixed with its `key`. */
  Row = "lane-matrix-row",
  /** Each row header cell is suffixed with the row `key`. */
  RowHead = "lane-matrix-row-head",
  /** Each lane cell is suffixed with `${rowKey}-${columnKey}`. */
  Cell = "lane-matrix-cell",
  Connector = "lane-matrix-connector",
  /** The vertical tree line: under a parent's label and through its nested rows. */
  Rail = "lane-matrix-rail",
  /** A control row's single spanning cell, suffixed with the row `key`. */
  ControlRow = "lane-matrix-control-row",
  LaneHead = "lane-matrix-lane-head",
}

export type LaneHeadTone = "neutral" | "semi" | "auto";

const headToneClass: Record<LaneHeadTone, string> = {
  neutral: "text-ink",
  semi: autonomyLevelTextClass.semi,
  auto: autonomyLevelTextClass.auto,
};

export interface LaneHeadProps {
  tone?: LaneHeadTone;
  /** Leading glyph (e.g. an orb). */
  icon?: ReactNode;
  title: string;
  /** One-line meaning under the title. */
  meaning?: string;
}

/** A column header of the lane matrix: glyph, lane name and a one-line meaning. */
export function LaneHead({ tone = "neutral", icon, title, meaning }: LaneHeadProps) {
  return (
    <div className="flex items-center gap-2" data-testid={LaneMatrixTestId.LaneHead}>
      {icon}
      <span>
        <b className={cn("block text-[13px] font-semibold", headToneClass[tone])}>{title}</b>
        {meaning && <small className="block text-[11.5px] font-normal text-ink-3">{meaning}</small>}
      </span>
    </div>
  );
}

export interface LaneMatrixColumn {
  key: string;
  header: ReactNode;
}

export interface LaneMatrixRow {
  key: string;
  /** Row header cell: icon, label, muted line, actions. */
  header: ReactNode;
  /** One cell per column, in column order (ignored by a control row). */
  cells?: ReactNode[];
  /** Hangs under the previous row with a tree connector. */
  nested?: boolean;
  /** The last nested row of its parent: the tree rail stops at its elbow. */
  nestedLast?: boolean;
  /**
   * `control`: a nested, last line that spans the whole row and holds only `header`
   * (e.g. a "show all" button under the nested rows).
   */
  kind?: "control";
  /** Slightly tinted (the default / global row). */
  tinted?: boolean;
}

/*
 * Tree geometry, against the row-head cell (top-aligned, so the label's position is fixed):
 * the label starts with a 30px IconTile inside `px-3 py-2.5`, so its centre is 12+15 = 27px
 * from the left and 10+15 = 25px from the top. A control row's 26px `sm` Button under `py-3`
 * centres at the same 25px. Change the padding, the tile or the button and these move too.
 */
const railX = "left-[27px]";
const iconY = "top-[25px]";
/** The last rail ends at the elbow: from the 1px over the previous border down to `iconY`. */
const railStop = "h-[26px]";

export interface LaneMatrixProps {
  /** Header of the first (row title) column. */
  rowHeader: ReactNode;
  /** Accessible table caption (screen readers only). */
  caption?: string;
  columns: LaneMatrixColumn[];
  rows: LaneMatrixRow[];
  ref?: Ref<HTMLTableElement>;
}

/**
 * The autonomy matrix frame: one bordered card, a header row of lanes, vertical column
 * dividers and a row header with a tree for nested rows: a rail runs from under the parent's
 * label through every nested row and stops at the elbow of the last one (`nestedLast`, or a
 * trailing `kind: "control"` row). Cells are the caller's (`LaneCell`s); on a phone the card
 * scrolls sideways.
 */
export function LaneMatrix({ rowHeader, caption, columns, rows, ref }: LaneMatrixProps) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-panel">
      <table
        className="w-full min-w-[820px] table-fixed border-separate border-spacing-0 text-[12.5px]"
        data-testid={LaneMatrixTestId.Root}
        ref={ref}
      >
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr>
            <th
              className="w-[260px] border-b border-line-2 bg-ink/[0.03] px-3 py-2.5 text-left font-medium text-ink-3"
              scope="col"
            >
              {rowHeader}
            </th>
            {columns.map((col) => (
              <th
                className="border-b border-l border-line-2 bg-ink/[0.03] px-3 py-2.5 text-left align-top font-medium text-ink-3"
                data-testid={`${LaneMatrixTestId.Head}-${col.key}`}
                key={col.key}
                scope="col"
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const control = row.kind === "control";
            const nested = control || row.nested;
            const last = control || row.nestedLast;
            // A parent row whose next row hangs under it starts the rail below its label.
            const parent = !nested && (rows[i + 1]?.nested || rows[i + 1]?.kind === "control");
            const head = (
              <>
                {nested && (
                  <>
                    <span
                      aria-hidden="true"
                      className={cn(
                        "absolute -top-px border-l border-line-2",
                        railX,
                        last ? railStop : "bottom-0",
                      )}
                      data-testid={LaneMatrixTestId.Rail}
                    />
                    <span
                      aria-hidden="true"
                      className={cn("absolute w-2.5 border-t border-line-2", railX, iconY)}
                      data-testid={LaneMatrixTestId.Connector}
                    />
                  </>
                )}
                {parent && (
                  <span
                    aria-hidden="true"
                    className={cn("absolute bottom-0 border-l border-line-2", railX, iconY)}
                    data-testid={LaneMatrixTestId.Rail}
                  />
                )}
                {/* Positioned, so the label (its icon tile) paints over the parent's stub. */}
                <div className={cn("relative", nested && "pl-[26px]")}>{row.header}</div>
              </>
            );
            const headClass = cn(
              "relative border-b border-line px-3 text-left align-top font-normal [tr:last-child>&]:border-b-0",
              control ? "py-3" : "py-2.5",
              row.tinted && "bg-ink/[0.025]",
            );
            return (
              <tr data-testid={`${LaneMatrixTestId.Row}-${row.key}`} key={row.key}>
                {control ? (
                  <td
                    className={headClass}
                    colSpan={columns.length + 1}
                    data-testid={`${LaneMatrixTestId.ControlRow}-${row.key}`}
                  >
                    {head}
                  </td>
                ) : (
                  <>
                    <th
                      className={headClass}
                      data-testid={`${LaneMatrixTestId.RowHead}-${row.key}`}
                      scope="row"
                    >
                      {head}
                    </th>
                    {columns.map((col, c) => (
                      <td
                        className={cn(
                          "border-b border-l border-line p-1.5 align-middle [tr:last-child>&]:border-b-0",
                          row.tinted && "bg-ink/[0.025]",
                        )}
                        data-testid={`${LaneMatrixTestId.Cell}-${row.key}-${col.key}`}
                        key={col.key}
                      >
                        {row.cells?.[c]}
                      </td>
                    ))}
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
