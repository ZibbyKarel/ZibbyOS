"use client";
import { type ReactNode, useEffect, useState } from "react";
import { cn } from "../../utils/cn";
import type { AutonomyLevel } from "../AutonomyLevelLabel/AutonomyLevelLabel";
import { Icon } from "../Icon/Icon";
import { LevelChip, LevelGlyph } from "../LevelChip/LevelChip";

export enum CascadeMatrixTestId {
  Root = "cascade-matrix-root",
  /** Column head, suffixed with the column `key` (`result` for the result head). */
  Head = "cascade-matrix-head",
  /** Row, suffixed with the row `key`. */
  Row = "cascade-matrix-row",
  /** Cell, suffixed with `${rowKey}-${columnKey}`. */
  Cell = "cascade-matrix-cell",
  /** Result cell, suffixed with the row `key`. */
  Result = "cascade-matrix-result",
  /** Level menu, suffixed with `${rowKey}-${columnKey}`. */
  LevelMenu = "cascade-matrix-level-menu",
  /** Level option inside the open menu, suffixed with the level. */
  LevelOption = "cascade-matrix-level-option",
  /** The "inherit" option of the open level menu. */
  Inherit = "cascade-matrix-inherit",
  /** Child picker menu, suffixed with the column `key`. */
  Picker = "cascade-matrix-picker",
  /** Picker item, suffixed with the item `key`. */
  PickerItem = "cascade-matrix-picker-item",
  /** The arrow on a column head's right edge, suffixed with the column `key`. */
  Arrow = "cascade-matrix-arrow",
  /** Group header row, suffixed with the group `key`. */
  GroupHead = "cascade-matrix-group-head",
}

export interface CascadePickerItem {
  key: string;
  label: string;
  /** Muted text at the right ("2 own"). */
  meta?: string;
  current?: boolean;
  onSelect: () => void;
}

export interface CascadeColumn {
  key: string;
  /** Small uppercase line ("team"). */
  type: string;
  /** Name line ("Frontend"). */
  name: string;
  /** Highlighted column: the scope being edited. */
  current?: boolean;
  /** Ancestor head: makes the head a button navigating there. */
  onSelect?: () => void;
  selectAriaLabel?: string;
  /** A round arrow button on the head's right edge opening a menu of children.
   *  Without a picker the arrow is static (shown whenever a column or the result follows). */
  picker?: { title: string; ariaLabel: string; items: CascadePickerItem[] };
}

export interface CascadeCell {
  /** Own value at this column; undefined = inherits (empty cell). */
  value?: AutonomyLevel;
  /** Level flowing in from the left (left half-line); omit on the first column. */
  inLevel?: AutonomyLevel;
  /** Level flowing out to the right (right half-line); omit for no right line. */
  outLevel?: AutonomyLevel;
  /** Own value overridden further right. */
  struck?: boolean;
  /** Click opens the level menu (an empty cell shows "+ Set" on hover). */
  editable?: boolean;
  /** Header of the level menu ("Changes team X and everything below"). */
  menuHeader?: string;
  /** When set, the menu offers "→ <inheritLabel>", which picks `undefined`. */
  inheritLabel?: string;
  ariaLabel: string;
}

export interface CascadeRow {
  key: string;
  label: ReactNode;
  /** Shows a lock button with this tooltip text (a ceiling-locked action). */
  lockedHint?: string;
  /** One cell per column. */
  cells: CascadeCell[];
  /** The effective level; rendered in the result column. */
  result?: AutonomyLevel;
  /** Last (60px) column, e.g. a remove button. */
  trailing?: ReactNode;
  onPick?: (columnKey: string, level: AutonomyLevel | undefined) => void;
}

export interface CascadeGroup {
  key: string;
  label: string;
  rows: CascadeRow[];
}

export interface CascadeMatrixProps {
  columns: CascadeColumn[];
  groups: CascadeGroup[];
  /** The sticky head's first cell; omit for no sticky head at all (compact tables). */
  firstHead?: { small: string; label: string };
  /** Adds the result column ("APPLIES" / "result"); omit for none. */
  result?: { small: string; label: string };
  levelLabels?: Record<AutonomyLevel, string>;
  /** Text of the empty-cell hover pill. */
  addLabel?: string;
  /** Width of the first column in px. */
  labelWidth?: number;
  ariaLabel: string;
  /** Rendered under the rows, behind a divider. */
  footer?: ReactNode;
}

const defaultLevelLabels: Record<AutonomyLevel, string> = {
  manual: "Manual",
  semi: "Semi-auto",
  auto: "Auto",
};
const levels: AutonomyLevel[] = ["manual", "semi", "auto"];

const lineClass: Record<AutonomyLevel, string> = {
  manual: "bg-state-idle",
  semi: "bg-state-work",
  auto: "bg-accent",
};

const popClass =
  "absolute z-[25] flex flex-col gap-px rounded-xl border border-line-2 bg-sheet p-[5px] text-left shadow-[var(--shadow-pop)]";
const menuBtnClass =
  "flex h-8 w-full cursor-pointer items-center gap-[9px] rounded-lg px-2.5 text-[13px] text-ink hover:bg-panel-2";
const iconBtnClass =
  "inline-grid size-[22px] flex-none cursor-pointer place-items-center rounded-[7px] text-ink-3 hover:bg-raised hover:text-ink";

type OpenMenu = { kind: "level"; id: string } | { kind: "picker"; id: string };

/**
 * The autonomy cascade table: one row per action, one column per scope (base → … → current),
 * and a result column. Lines between cells show which level flows through; a chip marks every
 * scope that sets its own value. All text comes in through props.
 */
export function CascadeMatrix({
  columns,
  groups,
  firstHead,
  result,
  levelLabels = defaultLevelLabels,
  addLabel = "+ Set",
  labelWidth = 240,
  ariaLabel,
  footer,
}: CascadeMatrixProps) {
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const hasTrailing = groups.some((g) => g.rows.some((r) => r.trailing !== undefined));
  const template = [
    `${labelWidth}px`,
    columns.length > 0 ? `repeat(${columns.length}, minmax(0, 1fr))` : "",
    result ? "150px" : "",
    hasTrailing ? "60px" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const gridStyle = { gridTemplateColumns: template };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest?.("[data-cascade-owner='open']")) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = (next: OpenMenu) =>
    setOpen((cur) => (cur?.kind === next.kind && cur.id === next.id ? null : next));
  const ownerAttr = (kind: OpenMenu["kind"], id: string) =>
    open?.kind === kind && open.id === id ? "open" : undefined;

  const colTint = (c: CascadeColumn) => c.current && "bg-ink/[0.035]";

  return (
    <div
      aria-label={ariaLabel}
      className="rounded-xl border border-line bg-panel"
      data-testid={CascadeMatrixTestId.Root}
      role="table"
    >
      {firstHead && (
        <div
          className="sticky top-0 z-[15] grid items-stretch rounded-t-xl border-b border-line-2 bg-bg shadow-[0_8px_16px_-12px_rgba(0,0,0,0.45)]"
          role="row"
          style={gridStyle}
        >
          <div
            className="flex min-w-0 flex-col items-start justify-center gap-px py-[9px] pl-4 pr-1.5"
            role="columnheader"
          >
            <small className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-3">
              {firstHead.small}
            </small>
            <span className="max-w-full truncate text-[13px] font-medium text-ink-2">
              {firstHead.label}
            </span>
          </div>
          {columns.map((c, i) => {
            const isLast = i === columns.length - 1;
            const inner = (
              <>
                <small className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-3">
                  {c.type}
                </small>
                <span
                  className={cn(
                    "max-w-full truncate text-[13px]",
                    c.current ? "font-semibold text-ink" : "font-medium text-ink-2",
                  )}
                >
                  {c.name}
                </span>
              </>
            );
            const headCls =
              "flex w-full flex-col items-center justify-center gap-px py-[9px] px-1.5 text-center";
            const showArrow = c.picker || !isLast || result;
            return (
              <div
                className={cn(
                  "relative flex min-w-0 flex-col items-center justify-center border-l border-line text-center",
                  c.current && "bg-ink/[0.06] shadow-[inset_0_2px_0_var(--color-ink)]",
                )}
                data-cascade-owner={ownerAttr("picker", c.key)}
                data-testid={`${CascadeMatrixTestId.Head}-${c.key}`}
                key={c.key}
                role="columnheader"
              >
                {c.onSelect ? (
                  <button
                    aria-label={c.selectAriaLabel}
                    className={cn(headCls, "group h-full cursor-pointer hover:bg-panel-2")}
                    onClick={c.onSelect}
                    type="button"
                  >
                    {inner}
                  </button>
                ) : (
                  <div className={headCls}>{inner}</div>
                )}
                {c.picker ? (
                  <>
                    <button
                      aria-expanded={open?.kind === "picker" && open.id === c.key}
                      aria-haspopup="true"
                      aria-label={c.picker.ariaLabel}
                      className="absolute -right-3.5 top-1/2 z-[4] grid size-7 -translate-y-1/2 cursor-pointer place-items-center rounded-full border border-ink-3 bg-raised p-0 text-ink shadow-[0_0_0_3px_var(--color-bg)] hover:border-ink hover:bg-ink hover:text-on-ink aria-expanded:border-ink aria-expanded:bg-ink aria-expanded:text-on-ink"
                      data-testid={`${CascadeMatrixTestId.Arrow}-${c.key}`}
                      onClick={() => toggle({ kind: "picker", id: c.key })}
                      type="button"
                    >
                      <Icon name="arrow" size="sm" />
                    </button>
                    {open?.kind === "picker" && open.id === c.key && (
                      <div
                        className={cn(popClass, "right-[-120px] top-[calc(50%+20px)] w-60")}
                        data-testid={`${CascadeMatrixTestId.Picker}-${c.key}`}
                      >
                        <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-3">
                          {c.picker.title}
                        </div>
                        {c.picker.items.map((item) => (
                          <button
                            aria-current={item.current ? "true" : undefined}
                            className={cn(menuBtnClass, item.current && "bg-raised font-semibold")}
                            data-testid={`${CascadeMatrixTestId.PickerItem}-${item.key}`}
                            key={item.key}
                            onClick={() => {
                              setOpen(null);
                              item.onSelect();
                            }}
                            type="button"
                          >
                            {item.label}
                            {item.meta && (
                              <span className="ml-auto text-[11px] font-normal text-ink-3">
                                {item.meta}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  showArrow && (
                    <span
                      aria-hidden="true"
                      className="absolute -right-3.5 top-1/2 z-[4] grid size-7 -translate-y-1/2 place-items-center rounded-full border border-ink-3 bg-raised text-ink shadow-[0_0_0_3px_var(--color-bg)]"
                      data-testid={`${CascadeMatrixTestId.Arrow}-${c.key}`}
                    >
                      <Icon name="arrow" size="sm" />
                    </span>
                  )
                )}
              </div>
            );
          })}
          {result && (
            <div
              className="flex min-w-0 flex-col items-center justify-center gap-px border-l border-line-2 px-1.5 py-[9px] text-center"
              data-testid={`${CascadeMatrixTestId.Head}-result`}
              role="columnheader"
            >
              <small className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-ink-2">
                {result.small}
              </small>
              <span className="max-w-full truncate text-[13px] font-medium text-ink-2">
                {result.label}
              </span>
            </div>
          )}
          {hasTrailing && <div role="columnheader" />}
        </div>
      )}
      {groups.map((group, gi) => (
        <div key={group.key} role="rowgroup">
          <div
            className={cn(
              "grid items-stretch bg-bg",
              gi > 0 && "border-t border-line",
              gi === 0 && !firstHead && "rounded-t-xl",
            )}
            data-testid={`${CascadeMatrixTestId.GroupHead}-${group.key}`}
            role="row"
            style={gridStyle}
          >
            <span
              className="px-4 pb-1.5 pt-3.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-2"
              role="rowheader"
            >
              {group.label}
            </span>
            {columns.map((c) => (
              <span
                aria-hidden="true"
                className={cn("border-l border-line", colTint(c))}
                key={c.key}
                role="presentation"
              />
            ))}
            {result && (
              <span aria-hidden="true" className="border-l border-line-2" role="presentation" />
            )}
            {hasTrailing && (
              <span aria-hidden="true" className="border-l border-line" role="presentation" />
            )}
          </div>
          {group.rows.map((row) => {
            const lastOut = row.cells[row.cells.length - 1]?.outLevel;
            return (
              <div
                className="grid items-stretch border-t border-line hover:bg-ink/[0.025]"
                data-testid={`${CascadeMatrixTestId.Row}-${row.key}`}
                key={row.key}
                role="row"
                style={gridStyle}
              >
                <div
                  className="flex h-[38px] min-w-0 items-center gap-1.5 pl-4 pr-2"
                  role="rowheader"
                >
                  <span className="truncate text-[13.5px] text-ink">{row.label}</span>
                  {row.lockedHint && (
                    <button
                      aria-label={row.lockedHint}
                      className={iconBtnClass}
                      title={row.lockedHint}
                      type="button"
                    >
                      <Icon name="lock" size="xs" />
                    </button>
                  )}
                </div>
                {columns.map((c, ci) => {
                  const cell = row.cells[ci];
                  if (!cell)
                    return <div className="border-l border-line" key={c.key} role="cell" />;
                  const id = `${row.key}-${c.key}`;
                  const menuOpen = open?.kind === "level" && open.id === id;
                  const chip = cell.value && (
                    <LevelChip
                      level={cell.value}
                      struck={cell.struck}
                      variant={c.current ? "filled" : "outline"}
                    >
                      {levelLabels[cell.value]}
                    </LevelChip>
                  );
                  return (
                    <div
                      className={cn(
                        "relative flex h-[38px] min-w-0 items-center justify-center border-l border-line",
                        colTint(c),
                      )}
                      data-cascade-owner={ownerAttr("level", id)}
                      data-testid={`${CascadeMatrixTestId.Cell}-${id}`}
                      key={c.key}
                      role="cell"
                    >
                      {cell.inLevel && (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "pointer-events-none absolute left-0 right-1/2 top-1/2 -mt-px h-0.5 opacity-60",
                            lineClass[cell.inLevel],
                          )}
                          data-line="in"
                        />
                      )}
                      {cell.outLevel && (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "pointer-events-none absolute left-1/2 right-0 top-1/2 -mt-px h-0.5 opacity-60",
                            lineClass[cell.outLevel],
                          )}
                          data-line="out"
                        />
                      )}
                      {cell.editable ? (
                        <button
                          aria-expanded={menuOpen}
                          aria-haspopup="true"
                          aria-label={cell.ariaLabel}
                          className="group/cell absolute inset-x-1.5 inset-y-[3px] z-[2] flex cursor-pointer items-center justify-center rounded-lg hover:shadow-[inset_0_0_0_1px_var(--color-line-2)] focus-visible:shadow-[inset_0_0_0_1px_var(--color-line-2)]"
                          onClick={() => toggle({ kind: "level", id })}
                          type="button"
                        >
                          {chip || (
                            <span
                              className={cn(
                                "relative z-[1] h-[22px] items-center gap-1 rounded-full border border-dashed border-ink-3 bg-panel px-[9px] text-[11.5px] font-medium text-ink group-hover/cell:inline-flex group-focus-visible/cell:inline-flex",
                                menuOpen ? "inline-flex" : "hidden",
                              )}
                            >
                              {addLabel}
                            </span>
                          )}
                        </button>
                      ) : (
                        chip && <span aria-label={cell.ariaLabel}>{chip}</span>
                      )}
                      {menuOpen && (
                        <div
                          aria-label={cell.ariaLabel}
                          className={cn(
                            popClass,
                            "left-1/2 top-[calc(100%-2px)] w-[228px] -translate-x-1/2",
                          )}
                          data-testid={`${CascadeMatrixTestId.LevelMenu}-${id}`}
                          role="group"
                        >
                          {cell.menuHeader && (
                            <div className="mb-[3px] border-b border-line px-2.5 py-1.5 text-[11.5px] text-ink-3">
                              {cell.menuHeader}
                            </div>
                          )}
                          {levels.map((level) => (
                            <button
                              aria-pressed={cell.value === level}
                              className={cn(
                                menuBtnClass,
                                cell.value === level &&
                                  "bg-raised font-semibold after:ml-auto after:text-ink-2 after:content-['✓']",
                              )}
                              data-testid={`${CascadeMatrixTestId.LevelOption}-${level}`}
                              key={level}
                              onClick={() => {
                                setOpen(null);
                                row.onPick?.(c.key, level);
                              }}
                              type="button"
                            >
                              <LevelGlyph level={level} />
                              {levelLabels[level]}
                            </button>
                          ))}
                          {cell.inheritLabel && (
                            <>
                              <hr className="mx-0.5 my-1 border-0 border-t border-line" />
                              <button
                                aria-pressed={cell.value === undefined}
                                className={cn(
                                  menuBtnClass,
                                  "text-[12.5px] text-ink-2",
                                  cell.value === undefined &&
                                    "bg-raised font-semibold after:ml-auto after:text-ink-2 after:content-['✓']",
                                )}
                                data-testid={CascadeMatrixTestId.Inherit}
                                onClick={() => {
                                  setOpen(null);
                                  row.onPick?.(c.key, undefined);
                                }}
                                type="button"
                              >
                                {`→ ${cell.inheritLabel}`}
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {result && (
                  <div
                    className="relative flex h-[38px] min-w-0 items-center justify-center border-l border-line-2"
                    data-testid={`${CascadeMatrixTestId.Result}-${row.key}`}
                    role="cell"
                  >
                    {lastOut && (
                      <span
                        aria-hidden="true"
                        className={cn(
                          "pointer-events-none absolute left-0 right-1/2 top-1/2 -mt-px h-0.5 opacity-60",
                          lineClass[lastOut],
                        )}
                        data-line="in"
                      />
                    )}
                    {row.result && (
                      <LevelChip level={row.result} variant="result">
                        {levelLabels[row.result]}
                      </LevelChip>
                    )}
                  </div>
                )}
                {hasTrailing && (
                  <div
                    className="flex h-[38px] items-center justify-center border-l border-line"
                    role="cell"
                  >
                    {row.trailing}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {footer && <div className="border-t border-line">{footer}</div>}
    </div>
  );
}
