import type { WidgetFilters } from "@zibby/contracts";
import type { IconName, WidgetSkeletonKind, WidgetSpecies } from "@zibby/design-system";
import type { ReactNode } from "react";
import type { BridgeWidget, WidgetType } from "../grid/layout";
import { AutomationRunsWidget } from "./AutomationRunsWidget";
import { AutomationsWidget, AutomationsWidgetSettings } from "./AutomationsWidget";
import { BriefingWidget } from "./BriefingWidget";
import { BoardWidget } from "./BoardWidget";
import { BudgetsWidget } from "./BudgetsWidget";
import { ConnectedServicesWidget } from "./ConnectedServicesWidget";
import { DownloadsWidget } from "./DownloadsWidget";
import { GoalsWidget, GoalsWidgetSettings } from "./GoalsWidget";
import { IndicatorsWidget } from "./IndicatorsWidget";
import { IssuesFilterControls, IssuesWidget } from "./IssuesWidget";
import { MentionsWidget } from "./MentionsWidget";
import { NeedsYouWidget } from "./NeedsYouWidget";
import { NotesWidget } from "./NotesWidget";
import { PinsWidget } from "./PinsWidget";
import { PrFilterControls } from "./PrFilterControls";
import { PrsWidget, PrsWidgetSettings } from "./PrsWidget";
import { ProjectStatusWidget, ProjectStatusWidgetSettings } from "./ProjectStatusWidget";
import { ProposalsWidget } from "./ProposalsWidget";
import { QuickActionsWidget } from "./QuickActionsWidget";
import { RunsWidget } from "./RunsWidget";
import { TeamKbWidget, TeamKbWidgetSettings } from "./TeamKbWidget";
import { TodoWidget } from "./TodoWidget";
import { WidgetSortSettings } from "./widgetFilters";

/** What a row opens in the detail sheet. `key` is the row's `data-rk` value. */
export interface BridgeSelection {
  kind:
    | "issue"
    | "task"
    | "pr"
    | "run"
    | "quickAction"
    | "note"
    | "automation"
    | "project"
    | "vaultNote"
    | "approval"
    | "goal";
  id: string;
  /** Id of the widget the row lives in (arrow keys navigate within it). */
  widgetId: string;
  /** Unique row key within the board — equals the row element's `data-rk`. */
  key: string;
  /** The item's full detail page, when it has one — the phone dashboard navigates there
   *  instead of opening the sheet. Omitted for kinds without a page (pr, quickAction). */
  href?: string;
}

/** Header info a widget body reports to its frame (all optional). */
export interface BridgeWidgetInfo {
  /** First fetch still in flight — the frame shows a loader. */
  loading?: boolean;
  /** Item count, shown zero-padded next to the label. */
  count?: number;
  /** Items needing the operator — shown as the "N for you" pill when > 0. */
  you?: number;
  /** Weighted non-"you" score terms (`PRIORITY_WEIGHT`) — raises the widget's tier, never shown. */
  urgency?: number;
  /** Right-aligned header note. The frame shows "All clear" itself when empty. */
  aside?: string;
  /** Sync button in the frame header (must be referentially stable). */
  onRefresh?: () => void;
  /** The sync is running — the button is disabled and spins. */
  refreshing?: boolean;
  /** A filter pick is applied — marks the header filters button. */
  filtersActive?: boolean;
  /** Something in the widget is red — the frame gets a rose border. */
  alert?: boolean;
}

/**
 * Props every widget body receives.
 *
 * Contract for widget implementations:
 * - Call `onEmptyChange(true|false)` (in an effect, as data changes). Empty widgets show their
 *   type icon; the body stays mounted (hidden) so it keeps reporting.
 * - Call `onCountChange({ count, you, aside })` to drive the header.
 * - Every clickable row MUST carry `data-rk={key}` (same string as `BridgeSelection.key`) —
 *   the detail sheet measures `[data-rk="…"]` to anchor itself next to the row. Rows call
 *   `onOpen({ kind, id, widgetId: widget.id, key })`; mark the open row via `selection?.key`.
 */
export interface BridgeWidgetProps {
  widget: BridgeWidget;
  /** The header `+` toggle is on (only for `addable` widgets): show the add UI. */
  adding: boolean;
  /** Lets a widget end its own add mode (e.g. a closed add dialog). */
  onAddingChange?: (adding: boolean) => void;
  onEmptyChange: (empty: boolean) => void;
  onCountChange?: (info: BridgeWidgetInfo) => void;
  selection: BridgeSelection | null;
  onOpen: (selection: BridgeSelection) => void;
  /** Side the detail sheet opened to — pass to the selected `BoardRow`'s `sheetSide`. */
  sheetSide?: "left" | "right";
  /** Collapsed epic groups (`ui.bridge.epicClosed`), keyed by epic id (`none` = no epic). */
  epicClosed: Record<string, boolean>;
  onEpicToggle: (key: string, closed: boolean) => void;
  /** The header filters toggle is on (only for widgets with `Filters`): show the filter bar. */
  filtersOpen?: boolean;
  /** The header search toggle is on (only for `searchable` widgets): show the search box. */
  searchOpen?: boolean;
}

/** Props of a widget type's own section in the settings dialog — edits a local draft. */
export interface WidgetSettingsProps {
  draft: BridgeWidget;
  onChange: (next: BridgeWidget) => void;
}

/** Props of a widget type's filter controls — the live filter bar and the settings defaults. */
export interface WidgetFiltersProps {
  pick: WidgetFilters;
  /** The whole next pick, unset groups already dropped. */
  onChange: (next: WidgetFilters) => void;
}

export interface WidgetDefinition {
  /** i18n keys (next-intl, root namespace). */
  labelKey: `bridge.widget.${WidgetType}.label`;
  descKey: `bridge.widget.${WidgetType}.desc`;
  /** Glyph of the widget type — shown in its empty state. */
  icon: IconName;
  /** Body shape (spec §4) — the frame's `data-species`. */
  species: WidgetSpecies;
  /** Silhouette shown in the frame while the widget's first fetch is in flight. */
  skeleton: WidgetSkeletonKind;
  Component: (props: BridgeWidgetProps) => ReactNode;
  /** Has a header magnifier toggle that drives `BridgeWidgetProps.searchOpen`. */
  searchable?: true;
  /** Has a header `+` toggle that drives `BridgeWidgetProps.adding`. */
  addable?: true;
  /**
   * Filter controls of the type. Their presence adds the header filters toggle (drives
   * `BridgeWidgetProps.filtersOpen`) and a default-filters section to the settings dialog
   * (saved as `widget.filters`; the body starts from it via `useWidgetFilterPick`).
   */
  Filters?: (props: WidgetFiltersProps) => ReactNode;
  /** Type-specific section of the settings dialog, below the common name / remove part. */
  Settings?: (props: WidgetSettingsProps) => ReactNode;
}

export const WIDGETS: Record<WidgetType, WidgetDefinition> = {
  briefing: {
    labelKey: "bridge.widget.briefing.label",
    descKey: "bridge.widget.briefing.desc",
    icon: "coffee",
    species: "hero",
    skeleton: "hero",
    Component: BriefingWidget,
  },
  indicators: {
    labelKey: "bridge.widget.indicators.label",
    descKey: "bridge.widget.indicators.desc",
    icon: "pulse",
    species: "meters",
    skeleton: "num",
    Component: IndicatorsWidget,
  },
  issues: {
    labelKey: "bridge.widget.issues.label",
    descKey: "bridge.widget.issues.desc",
    icon: "bug",
    species: "groupedList",
    skeleton: "lines",
    Component: IssuesWidget,
    searchable: true,
    Filters: IssuesFilterControls,
    Settings: WidgetSortSettings,
  },
  prs: {
    labelKey: "bridge.widget.prs.label",
    descKey: "bridge.widget.prs.desc",
    icon: "branch",
    species: "stackList",
    skeleton: "lines",
    Component: PrsWidget,
    searchable: true,
    Filters: PrFilterControls,
    Settings: PrsWidgetSettings,
  },
  runs: {
    labelKey: "bridge.widget.runs.label",
    descKey: "bridge.widget.runs.desc",
    icon: "play",
    species: "statusRail",
    skeleton: "rail",
    Component: RunsWidget,
  },
  automationRuns: {
    labelKey: "bridge.widget.automationRuns.label",
    descKey: "bridge.widget.automationRuns.desc",
    icon: "clock",
    species: "timeline",
    skeleton: "axis",
    Component: AutomationRunsWidget,
  },
  pins: {
    labelKey: "bridge.widget.pins.label",
    descKey: "bridge.widget.pins.desc",
    icon: "pin",
    species: "launcher",
    skeleton: "tiles",
    Component: PinsWidget,
  },
  todo: {
    labelKey: "bridge.widget.todo.label",
    descKey: "bridge.widget.todo.desc",
    icon: "pen",
    species: "paper",
    skeleton: "paper",
    Component: TodoWidget,
    addable: true,
  },
  quickActions: {
    labelKey: "bridge.widget.quickActions.label",
    descKey: "bridge.widget.quickActions.desc",
    icon: "bolt",
    species: "chipPalette",
    skeleton: "chips",
    Component: QuickActionsWidget,
    addable: true,
  },
  teamKb: {
    labelKey: "bridge.widget.teamKb.label",
    descKey: "bridge.widget.teamKb.desc",
    icon: "book",
    species: "readingList",
    skeleton: "lines",
    Component: TeamKbWidget,
    Settings: TeamKbWidgetSettings,
  },
  proposals: {
    labelKey: "bridge.widget.proposals.label",
    descKey: "bridge.widget.proposals.desc",
    icon: "spark",
    species: "decisionCards",
    skeleton: "cards",
    Component: ProposalsWidget,
  },
  budgets: {
    labelKey: "bridge.widget.budgets.label",
    descKey: "bridge.widget.budgets.desc",
    icon: "dollar",
    species: "meters",
    skeleton: "meters",
    Component: BudgetsWidget,
  },
  mentions: {
    labelKey: "bridge.widget.mentions.label",
    descKey: "bridge.widget.mentions.desc",
    icon: "chat",
    species: "feed",
    skeleton: "lines",
    Component: MentionsWidget,
  },
  projectStatus: {
    labelKey: "bridge.widget.projectStatus.label",
    descKey: "bridge.widget.projectStatus.desc",
    icon: "branch",
    species: "tileGrid",
    skeleton: "tiles",
    Component: ProjectStatusWidget,
    Settings: ProjectStatusWidgetSettings,
  },
  notes: {
    labelKey: "bridge.widget.notes.label",
    descKey: "bridge.widget.notes.desc",
    icon: "book",
    species: "readingList",
    skeleton: "tree",
    Component: NotesWidget,
    addable: true,
  },
  connectedServices: {
    labelKey: "bridge.widget.connectedServices.label",
    descKey: "bridge.widget.connectedServices.desc",
    icon: "plug",
    species: "readingList",
    skeleton: "lines",
    Component: ConnectedServicesWidget,
    addable: true,
  },
  goals: {
    labelKey: "bridge.widget.goals.label",
    descKey: "bridge.widget.goals.desc",
    icon: "compass",
    species: "stackList",
    skeleton: "cards",
    Component: GoalsWidget,
    Settings: GoalsWidgetSettings,
  },
  automations: {
    labelKey: "bridge.widget.automations.label",
    descKey: "bridge.widget.automations.desc",
    icon: "clock",
    species: "readingList",
    skeleton: "lines",
    Component: AutomationsWidget,
    Settings: AutomationsWidgetSettings,
  },
  downloads: {
    labelKey: "bridge.widget.downloads.label",
    descKey: "bridge.widget.downloads.desc",
    icon: "arrowDown",
    species: "meters",
    skeleton: "num",
    addable: true,
    Component: DownloadsWidget,
  },
  board: {
    labelKey: "bridge.widget.board.label",
    descKey: "bridge.widget.board.desc",
    icon: "tasks",
    species: "meters",
    skeleton: "num",
    Component: BoardWidget,
  },
  needsYou: {
    labelKey: "bridge.widget.needsYou.label",
    descKey: "bridge.widget.needsYou.desc",
    icon: "bell",
    species: "feed",
    skeleton: "lines",
    Component: NeedsYouWidget,
  },
};

/** Catalog / board order of the widget types. */
export const WIDGET_TYPES = Object.keys(WIDGETS) as WidgetType[];
