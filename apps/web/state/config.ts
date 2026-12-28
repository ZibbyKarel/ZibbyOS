/**
 * Static dashboard configuration — navigation, option lists and icon/tool
 * picker inventories. No domain content or default values live here: skills,
 * integrations, agents and workflows all start empty and are created by the
 * user (see store.tsx). Files are the source of truth.
 */
import type { IconName, SelectOption } from "@zibby/design-system";
import type { Route } from "next";

/** A section sub-tab. */
export interface SubTabConfig {
  id: string;
  href: Route;
  /** Leading glyph, only where the redesign mockups show one (Znalosti). */
  icon?: IconName;
  /** Path prefix owning this tab when `href` is only its first sub-page
   *  (e.g. `/foo` for a tab at `/foo/first`); defaults to `href`. */
  matchPrefix?: string;
}

export interface SectionConfig {
  id: string;
  glyph: IconName;
  /** Section-level fallback route (AppHeader's section nav) — its first tab. */
  href: Route;
  tabs: readonly SubTabConfig[];
}

/**
 * ZB-01: the old flat `NAV_ITEMS` catalog list became the ZibbyOS 7-section IA
 * (`ROUTE-MAP.md` §1) for the `AppHeader` section nav + `SubNav` sub-tabs.
 * `NAV_ITEMS`/`SETTINGS_ITEM` were removed in ZB-13 along with their last reader,
 * the old `ChatToolDock` leaf-level tool list.
 */
export const SECTIONS = [
  {
    id: "dashboard",
    glyph: "dashboard",
    href: "/dashboard" as Route,
    tabs: [
      { id: "map", href: "/dashboard" as Route },
      { id: "board", href: "/dashboard/board" as Route },
      // Roadmap items + GitHub PRs awaiting the operator (docs/plans/inbox-ui-spec.md). The Issues /
      // Pull requests / Briefings tabs are gone (PR + issue detail routes stay, reached from widgets).
      { id: "overview", href: "/dashboard/inbox" as Route },
    ],
  },
  {
    id: "work",
    glyph: "tasks",
    // todo-14: the Tasks list merged into `/activity/runs`; `/work/tasks` redirects there.
    href: "/work/goals" as Route,
    tabs: [
      { id: "goals", href: "/work/goals" as Route },
      { id: "workflows", href: "/work/workflows" as Route },
      { id: "automations", href: "/work/automations" as Route },
      { id: "downloads", href: "/work/downloads" as Route },
    ],
  },
  {
    id: "companies",
    glyph: "portfolio",
    href: "/companies" as Route,
    tabs: [
      { id: "companies", href: "/companies" as Route },
      { id: "teams", href: "/teams" as Route },
      { id: "projects", href: "/projects" as Route },
    ],
  },
  {
    id: "workforce",
    glyph: "bot",
    href: "/workforce/agents" as Route,
    // Registries keep their `/system/registries/*` routes but belong to this section.
    tabs: [
      { id: "agents", href: "/workforce/agents" as Route },
      { id: "departments", href: "/workforce/departments" as Route },
      { id: "skills", href: "/system/registries/skills" as Route },
      { id: "commands", href: "/system/registries/commands" as Route },
      { id: "mcp", href: "/system/registries/mcp" as Route },
      { id: "hooks", href: "/system/registries/hooks" as Route },
      { id: "marketplaces", href: "/workforce/marketplaces" as Route },
    ],
  },
  {
    id: "activity",
    glyph: "pulse",
    href: "/activity/log",
    tabs: [
      { id: "log", href: "/activity/log" },
      { id: "runs", href: "/activity/runs" },
      // todo-19: moved here from Governance; `/governance/approvals` redirects.
      { id: "approvals", href: "/activity/approvals" as Route },
      // todo-18: the Overview's OPEN PRS number lands here.
      { id: "pull-requests", href: "/activity/pull-requests" as Route },
      { id: "channels", href: "/activity/channels" as Route },
    ],
  },
  {
    id: "knowledge",
    glyph: "brain",
    href: "/knowledge/brain" as Route,
    tabs: [
      { id: "brain", href: "/knowledge/brain" as Route, icon: "graph" },
      { id: "maintenance", href: "/knowledge/maintenance" as Route, icon: "refresh" },
    ],
  },
  {
    id: "governance",
    glyph: "shieldCheck",
    href: "/governance/autonomy" as Route,
    tabs: [
      { id: "autonomy", href: "/governance/autonomy" as Route },
      { id: "gates", href: "/governance/gates" as Route },
      { id: "patterns", href: "/governance/patterns" as Route },
      { id: "budgets", href: "/governance/budgets" as Route },
      { id: "spend", href: "/governance/spend" as Route },
    ],
  },
  {
    id: "system",
    glyph: "cog",
    href: "/system/settings/general" as Route,
    // The five settings pages (redesign v2: `ai-models` → `ai-engines`, `activity` folded into
    // General as the live-log panel, new `access` page). Icons match the settings left rail.
    tabs: [
      { id: "general", href: "/system/settings/general" as Route, icon: "gear" },
      { id: "access", href: "/system/settings/access" as Route, icon: "lock" },
      { id: "ai-engines", href: "/system/settings/ai-engines" as Route, icon: "sparkles" },
      { id: "runtime", href: "/system/settings/runtime" as Route, icon: "cog" },
      { id: "status", href: "/system/settings/status" as Route, icon: "pulse" },
      { id: "inventory", href: "/system/inventory" as Route, icon: "server" },
    ],
  },
] as const satisfies readonly SectionConfig[];

export type SectionId = (typeof SECTIONS)[number]["id"];

/**
 * Reverse lookup — which section a pathname belongs to, for the `AppHeader`
 * section nav's active-item highlight (`usePathname()`). First match wins, so
 * specific prefixes go before generic ones. Falls back to `"dashboard"`.
 */
const PATH_SECTION: readonly (readonly [prefix: string, section: SectionId])[] = [
  ["/dashboard", "dashboard"],
  ["/work", "work"],
  ["/companies", "companies"],
  ["/teams", "companies"],
  ["/projects", "companies"],
  ["/workforce", "workforce"],
  ["/activity", "activity"],
  ["/knowledge", "knowledge"],
  ["/governance", "governance"],
  ["/system/registries", "workforce"],
  ["/system", "system"],
];

export function sectionForPath(pathname: string): SectionId {
  const match = PATH_SECTION.find(
    ([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  return match?.[1] ?? "dashboard";
}

export const THINKING_OPTIONS: SelectOption[] = [
  { value: "high", label: "high" },
  { value: "medium", label: "medium" },
  { value: "low", label: "low" },
];

/**
 * Agent catalog categories are now a dynamic, user-managed taxonomy served by
 * `GET /api/agents/categories` (see `features/agents/queries.ts`) — names and
 * glyphs live there, not in this static config. The shipped defaults are seeded
 * by the backend on first run.
 */

/** Glyphs offered in the category and agent editor icon pickers. */
export const AGENT_GLYPHS: IconName[] = [
  "compass",
  "code",
  "flask",
  "doc",
  "check",
  "search",
  "bot",
  "brain",
  "shield",
  "spark",
  "film",
  "cart",
  "server",
  "flow",
  "gear",
];

/** Tools an agent can be granted in the editor. */
export const AGENT_TOOLS = ["read", "write", "bash", "git", "web"] as const;
