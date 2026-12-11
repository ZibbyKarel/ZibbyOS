import type { ReactNode, Ref } from "react";
import { Icon } from "../Icon/Icon";
import type { IconName } from "../Icon/Icon";
import { EngineGlyph } from "../EngineBadge/EngineBadge";
import { Monogram } from "../Monogram/Monogram";
import { Tag } from "../Tag/Tag";

export enum PortraitCardTestId {
  Root = "portrait-card-root",
  Avatar = "portrait-card-avatar",
  Status = "portrait-card-status",
  Tag = "portrait-card-tag",
  Engine = "portrait-card-engine",
  Name = "portrait-card-name",
  Role = "portrait-card-role",
  Now = "portrait-card-now",
  Model = "portrait-card-model",
  Effort = "portrait-card-effort",
  Tools = "portrait-card-tools",
  Chips = "portrait-card-chips",
  Stats = "portrait-card-stats",
  Stat = "portrait-card-stat",
}

export interface PortraitCardStat {
  value: string;
  label: string;
}

export interface PortraitCardProps {
  name: string;
  /** Top-right slot, e.g. a `StatePill`. */
  status?: ReactNode;
  /** Neutral tag, e.g. the department code (a department is text, never a colour). */
  tag?: string;
  /** Short mono engine mark on the avatar (an engine id such as "claude" shows its icon; any other text shows as-is); its `engineLabel` is the accessible name. */
  engine?: string;
  engineLabel?: string;
  /** Icon avatar: a neutral tile with this glyph instead of the name monogram. */
  glyph?: IconName;
  role?: string;
  /** "Právě: …" line; `tone` colours it (violet = working, sky = thinking). */
  now?: { text: string; tone: "run" | "think" };
  model?: string;
  /** Reasoning effort: 1-3 filled bars + a label. */
  effort?: { level: 0 | 1 | 2 | 3; label: string };
  /** Tool glyph tiles. */
  tools?: ReactNode[];
  /** Extra chips under the tools (app-only badges such as "used in N workflows"). */
  chips?: ReactNode;
  /** Compact metric row; omitted when absent. */
  stats?: PortraitCardStat[];
  onClick?: () => void;
  ariaLabel?: string;
  ref?: Ref<HTMLButtonElement>;
}

const nowTone = { run: "text-run", think: "text-state-think" } as const;

/**
 * Portrait card (design `.ag`): a p1 card with a neutral 64px avatar + engine mark and
 * the state pill, name, role, neutral tags (model mono, effort, department), tools and a
 * compact metric row. On a phone the avatar shrinks to 36px.
 */
export function PortraitCard({
  name,
  status,
  tag,
  engine,
  engineLabel,
  glyph,
  role,
  now,
  model,
  effort,
  tools,
  chips,
  stats,
  onClick,
  ariaLabel,
  ref,
}: PortraitCardProps) {
  return (
    <button
      aria-label={ariaLabel ?? name}
      className="flex min-w-0 cursor-pointer flex-col gap-3 rounded-[12px] border border-line bg-panel p-4 text-left transition-[border-color] hover:border-line-2 focus-visible:outline-2 focus-visible:outline-accent"
      data-testid={PortraitCardTestId.Root}
      onClick={onClick}
      ref={ref}
      type="button"
    >
      <span className="flex min-w-0 items-start gap-3">
        <span className="relative shrink-0" data-testid={PortraitCardTestId.Avatar}>
          {glyph ? (
            <span className="grid size-16 place-items-center rounded-[16px] border border-line bg-raised text-ink-2 max-sm:size-9 max-sm:rounded-[10px] [&_svg]:size-7 max-sm:[&_svg]:size-4">
              <Icon name={glyph} />
            </span>
          ) : (
            // ponytail: the monogram stays 64px on a phone; the app always passes a glyph.
            <Monogram name={name} size="lg" />
          )}
          {engine && (
            <span
              aria-label={engineLabel}
              className="absolute right-[-6px] bottom-[-4px] inline-grid h-[18px] min-w-[18px] place-items-center rounded-[5px] border border-line-2 bg-raised px-[3px] font-mono text-[9.5px] leading-none font-semibold text-ink shadow-[0_0_0_2px_var(--color-panel)]"
              data-testid={PortraitCardTestId.Engine}
              role="img"
              title={engineLabel}
            >
              <EngineGlyph engine={engine} />
            </span>
          )}
        </span>
        <span className="block min-w-0 flex-1">
          <span
            className="block truncate text-[14px] leading-[1.35] font-semibold text-ink"
            data-testid={PortraitCardTestId.Name}
          >
            {name}
          </span>
          {role && (
            <span
              className="mt-[2px] line-clamp-2 text-[12px] text-ink-3"
              data-testid={PortraitCardTestId.Role}
            >
              {role}
            </span>
          )}
        </span>
        {status && (
          <span className="shrink-0" data-testid={PortraitCardTestId.Status}>
            {status}
          </span>
        )}
      </span>
      {now && (
        <span
          className={`block max-w-full truncate text-[12px] ${nowTone[now.tone]}`}
          data-testid={PortraitCardTestId.Now}
        >
          {now.text}
        </span>
      )}
      {(model || effort || tag) && (
        <span className="flex flex-wrap gap-[6px]">
          {model && (
            <Tag mono data-testid={PortraitCardTestId.Model}>
              {model}
            </Tag>
          )}
          {effort && (
            <Tag data-level={effort.level} data-testid={PortraitCardTestId.Effort}>
              <span aria-hidden="true" className="inline-flex h-[10px] items-end gap-[2px]">
                {[1, 2, 3].map((n) => (
                  <i
                    className={`block w-[3px] rounded-[1px] ${n <= effort.level ? "bg-ink-2" : "bg-ink/20"}`}
                    key={n}
                    style={{ height: 3 + n * 2 }}
                  />
                ))}
              </span>
              {effort.label}
            </Tag>
          )}
          {tag && <Tag data-testid={PortraitCardTestId.Tag}>{tag}</Tag>}
        </span>
      )}
      {tools && tools.length > 0 && (
        <span className="flex gap-[4px]" data-testid={PortraitCardTestId.Tools}>
          {tools.map((tool, i) => (
            <span
              className="grid size-[26px] place-items-center rounded-[7px] bg-ink/[0.05] text-ink-2"
              key={i}
            >
              {tool}
            </span>
          ))}
        </span>
      )}
      {chips && (
        <span className="flex flex-wrap gap-[6px]" data-testid={PortraitCardTestId.Chips}>
          {chips}
        </span>
      )}
      {stats && stats.length > 0 && (
        // The compact metric row (`MetricStrip` look) in spans — a button only takes phrasing content.
        <span
          className="mt-auto flex flex-wrap gap-x-6 gap-y-2"
          data-testid={PortraitCardTestId.Stats}
        >
          {stats.map((s) => (
            <span className="flex flex-col" data-testid={PortraitCardTestId.Stat} key={s.label}>
              <b className="text-[22px] leading-[1.2] font-light tracking-[-0.03em] text-ink tabular-nums">
                {s.value}
              </b>
              <span className="text-[12px] text-ink-3">{s.label}</span>
            </span>
          ))}
        </span>
      )}
    </button>
  );
}
