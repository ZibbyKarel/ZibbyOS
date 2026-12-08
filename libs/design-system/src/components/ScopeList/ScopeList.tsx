import { cn } from "../../utils/cn";
import { CountPill } from "../CountPill/CountPill";

export enum ScopeListTestId {
  Root = "scope-list-root",
  /** Suffixed with the item `id`. */
  Item = "scope-list-item",
}

export interface ScopeListItem {
  id: string;
  label: string;
  /** The (translated) node type word shown after the label ("team"). */
  type: string;
  /** Nesting level: indents 16px per level. */
  depth: number;
  /** Number of own overrides; hidden when 0 or missing. */
  count?: number;
  countAriaLabel?: string;
}

export interface ScopeListProps {
  items: ScopeListItem[];
  selectedId?: string;
  onSelect: (id: string) => void;
  ariaLabel: string;
}

/** A flat, pre-ordered, indented list of scopes (base, company, team, project) with override counts. */
export function ScopeList({ items, selectedId, onSelect, ariaLabel }: ScopeListProps) {
  return (
    <div
      aria-label={ariaLabel}
      className="flex min-h-0 flex-col gap-px overflow-y-auto px-2 pb-3 pt-1"
      data-testid={ScopeListTestId.Root}
      role="group"
    >
      {items.map((item) => {
        const current = item.id === selectedId;
        return (
          <button
            aria-current={current ? "true" : undefined}
            className={cn(
              "flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg pr-2 text-left text-[13px]",
              current
                ? "bg-raised font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-line-2)]"
                : "text-ink-2 hover:bg-panel-2 hover:text-ink",
            )}
            data-testid={`${ScopeListTestId.Item}-${item.id}`}
            key={item.id}
            onClick={() => onSelect(item.id)}
            style={{ paddingLeft: 10 + item.depth * 16 }}
            type="button"
          >
            <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
              {item.label}
            </span>
            <span className="text-[11px] font-normal text-ink-3">{item.type}</span>
            {item.count ? (
              <CountPill ariaLabel={item.countAriaLabel}>{item.count}</CountPill>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
