import { z } from "zod";
import {
  AiEngineSchema,
  MODEL_FAMILY_PRESETS,
  ModelFamilySchema,
  OpencodeTierModelsSchema,
} from "../ai-providers/ai-providers.schema";
import { AgentIdSchema } from "../agents/agent.schema";
import { ChatPersonaSchema, CustomPersonaSchema } from "../chat/chat.schema";
import { DownloadDirSchema } from "../downloads/download.schema";
import { ProjectIdSchema } from "../projects/project.schema";
import { TeamIdSchema } from "../teams/team.schema";

/** Bridge board density — scales the design-system spacing tokens system-wide. A stored
 *  legacy `open` (the retired 4th level) keeps loading: it is coerced to `airy`. */
export const DensitySchema = z.preprocess(
  (v) => (v === "open" ? "airy" : v),
  z.enum(["compact", "comfort", "airy"]),
);
export type Density = z.infer<typeof DensitySchema>;

/**
 * Filter pick of a Bridge widget — one shape for every widget type; each type reads only the
 * keys its filter controls offer. An empty/absent list leaves that group unfiltered.
 */
export const WidgetFiltersSchema = z
  .object({
    review: z.array(z.enum(["waiting", "changes", "approved"])).optional(),
    ci: z.array(z.enum(["conflict", "failing", "passing"])).optional(),
    /** @deprecated Legacy "only mine" flag, read only; superseded by `owner: "mine"`. */
    mine: z.boolean().optional(),
    /** Author groups, OR-ed like the other lists; a stored single string reads as a one-item list. */
    owner: z.preprocess(
      (v) => (typeof v === "string" ? [v] : v),
      z.array(z.enum(["mine", "others"])).optional(),
    ),
    /** Team values: a team code owner slug on `prs` (review requested of it), a team id elsewhere. */
    teams: z.array(z.string().min(1)).optional(),
    /** Company ids. */
    companies: z.array(z.string().min(1)).optional(),
  })
  .strict();
export type WidgetFilters = z.infer<typeof WidgetFiltersSchema>;

/** List order of a sortable widget (`prs`, `issues`): last change or creation date, either way. */
export const WidgetSortSchema = z.enum([
  "updated-desc",
  "updated-asc",
  "created-desc",
  "created-asc",
]);
export type WidgetSort = z.infer<typeof WidgetSortSchema>;

/** A widget stored before `filters` existed carries its PR defaults as `prFilters`. */
function migrateLegacyFilters(value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("prFilters" in value)) return value;
  const { prFilters, ...rest } = value as Record<string, unknown>;
  return "filters" in rest ? rest : { ...rest, filters: prFilters };
}

/**
 * One widget placed on the Bridge's 12-column board. `x`/`w` are column units (the
 * widget must fit the grid), `y`/`h` are row units (unbounded downwards).
 */
export const BridgeWidgetSchema = z.preprocess(
  migrateLegacyFilters,
  z.object({
    id: z.string().min(1),
    /** Catalog entry this widget renders. */
    type: z.enum([
      "briefing",
      "indicators",
      "issues",
      "prs",
      "runs",
      "pins",
      "todo",
      "quickActions",
      "teamKb",
      "proposals",
      "budgets",
      "mentions",
      "automationRuns",
      "projectStatus",
      "notes",
      "connectedServices",
      "goals",
      "automations",
      "downloads",
      "board",
      "needsYou",
    ]),
    x: z.number().int().min(0).max(11),
    y: z.number().int().min(0),
    w: z.number().int().min(1).max(12),
    h: z.number().int().min(1),
    /**
     * Optional scope: `teamId` = the team a `teamKb` widget shows; `projectIds` = the projects a
     * `projectStatus` widget shows (absent / empty = every project); `goalIds` = the goals a
     * `goals` widget shows (absent / empty = every enabled goal); `automationIds` = the automations an
     * `automations` widget lists (absent / empty = all).
     */
    scope: z
      .object({
        teamId: TeamIdSchema.optional(),
        projectIds: z.array(ProjectIdSchema).optional(),
        goalIds: z.array(AgentIdSchema).optional(),
        automationIds: z.array(AgentIdSchema).optional(),
      })
      .strict()
      .optional(),
    /** Operator-given widget name; absent = the widget type's default label. */
    title: z.string().trim().min(1).max(60).optional(),
    /** Default filter pick of a filterable widget, edited in its settings. */
    filters: WidgetFiltersSchema.optional(),
    /** List order of a sortable widget, edited in its settings; absent = `updated-desc`. */
    sort: WidgetSortSchema.optional(),
    /** `prs` widget: `false` = a flat list of the matching PRs, no stacks; absent = stacks shown. */
    showStacks: z.boolean().optional(),
  }),
);
export type BridgeWidget = z.infer<typeof BridgeWidgetSchema>;

/** Widget types that no longer exist (todo-16: `tasks` folded into `runs`). */
const REMOVED_WIDGET_TYPES: readonly unknown[] = ["tasks"];

/**
 * A stored board layout. Widgets of a removed type are dropped before validation — one stale
 * widget must not fail the whole config (the store would then reset every knob to its default).
 */
const BridgeLayoutSchema = z.preprocess(
  (value) =>
    Array.isArray(value)
      ? value.filter(
          (w: unknown) =>
            !(
              typeof w === "object" &&
              w !== null &&
              REMOVED_WIDGET_TYPES.includes((w as { type?: unknown }).type)
            ),
        )
      : value,
  z.array(BridgeWidgetSchema),
);

/**
 * Operator UI preferences persisted server-side (so they follow the operator across
 * browsers). `prefault` — not `default` — so the nested field defaults are applied to
 * an absent block (zod 4's `default` would skip parsing the `{}`).
 */
export const UiSettingsSchema = z.object({
  /** System-wide spacing density. Default `"airy"`. */
  density: DensitySchema.default("airy"),
  bridge: z
    .object({
      /** Current board layout; `null` = the built-in DEFAULT preset. */
      layout: BridgeLayoutSchema.nullable().default(null),
      /** Name of the active preset (`DEFAULT`, `REVIEW`, a saved name, or `CUSTOM`). */
      preset: z.string().min(1).default("DEFAULT"),
      /** Operator-saved named layouts. */
      saved: z.record(z.string(), BridgeLayoutSchema).default({}),
      /** Legacy: saved layouts shown in the header, read only while `arranged` is null. */
      favorites: z.array(z.string()).default([]),
      /**
       * Layout order from the layout manager: `shown` sit in the header in order, `hidden`
       * behind its dropdown; DEFAULT is a layout like any other. `null` = never arranged (DEFAULT, REVIEW
       * + `favorites` shown).
       */
      arranged: z
        .object({ shown: z.array(z.string()), hidden: z.array(z.string()) })
        .nullable()
        .default(null),
      /** Deleted built-in layouts (only `REVIEW` is deletable). */
      removed: z.array(z.string()).default([]),
      /** Widget id -> collapsed. */
      collapsed: z.record(z.string(), z.boolean()).default({}),
      /** Epic group key -> closed (Issues widget). */
      epicClosed: z.record(z.string(), z.boolean()).default({}),
      /** Revision of the built-in layouts the saved DEFAULT was last reconciled with; the web
       *  drops a saved DEFAULT from an older revision once (bridge redesign = 2). */
      designRev: z.number().int().default(1),
      /** Detail-sheet kind -> desktop width in % of the page width (multiples of 5, 15-95). */
      sheetWidths: z
        .record(z.string(), z.number().int().min(15).max(95).multipleOf(5))
        .default({})
        .catch({}),
    })
    .prefault({}),
});
export type UiSettings = z.infer<typeof UiSettingsSchema>;

/**
 * Operator-owned runtime system config — `data/system-config.json`. These knobs were
 * formerly start-only environment variables (`TASK_TICK_MS`, `GOAL_AUTO_RESUME`, …);
 * they are now file-backed and editable from `/settings`, in
 * keeping with the Law "files are the source of truth". A missing/garbage file reads
 * as the schema default — every field has one, so `{}` parses to a complete config and
 * the defaults reproduce the historical "env unset" behaviour exactly.
 *
 * `.strict()` so a stale/renamed key can't smuggle in a knob the server doesn't honour.
 */
/** Auto-compaction threshold: % of the context window filled before compacting. */
export const AutoCompactPctSchema = z.number().int().min(50).max(95);

export const SystemConfigSchema = z
  .object({
    /** Task scheduler heartbeat (ms). `0` disables the loop (drive `tick()` directly). */
    taskTickMs: z.number().int().min(0).default(30_000),
    /**
     * An agent or workflow run with no log activity for this many minutes is stuck: it is
     * restarted (the wait doubles each time). `0` turns the detection off.
     */
    stuckRunMinutes: z.number().int().min(0).default(30),
    /** Automatic restarts of a stuck run before it is handed to the operator. */
    stuckRunMaxRestarts: z.number().int().min(0).default(2),
    /** Stuck-run watcher heartbeat (ms). `0` disables. */
    stuckRunTickMs: z.number().int().min(0).default(60_000),
    /** Channel watcher poll interval (ms). `0` disables. */
    channelTickMs: z.number().int().min(0).default(30_000),
    /** Monitor watcher poll interval (ms) — CI status alerts (N3). `0` disables. */
    monitorTickMs: z.number().int().min(0).default(300_000),
    /**
     * Project-health watcher tick (ms, TODO 11). Each tick checks every project whose
     * own `healthCheck.intervalSec` has elapsed. `0` disables.
     */
    projectHealthTickMs: z.number().int().min(0).default(30_000),
    /** Automation scheduler loop interval (ms). `0` disables (the historical default). */
    automationTickMs: z.number().int().min(0).default(0),
    /** Limit-resume daemon scan interval (ms). `0` disables. */
    limitResumeTickMs: z.number().int().min(0).default(60_000),
    /** Max auto-resume cycles a limit-paused run gets before it is parked/failed. */
    limitResumeMax: z.number().int().min(1).default(3),
    /**
     * On boot, auto-re-dispatch `running`/`paused-limit` loops (unattended/headless
     * mode). Default `false` → loops are parked `awaiting-resume` for an explicit
     * operator resume (Law 3). The operator enables this for a launchd daemon.
     */
    goalAutoResume: z.boolean().default(false),
    /**
     * The conversational personality of the chat butler. Only ZIBBY's tone varies;
     * the answer/ask/act governor is constant. Read at chat-turn time (live, no
     * restart); applies to the next conversation. Default `"jarvis"`. A built-in id
     * (`ChatPersonaSchema`) or a `customPersonas` id; an unknown id falls back to jarvis.
     */
    chatPersona: z.string().min(1).max(80).default("jarvis"),
    /**
     * Operator-authored personalities (todo-23), selectable as `chatPersona`. Ids are
     * unique and never shadow a built-in id.
     */
    customPersonas: z
      .array(CustomPersonaSchema)
      .max(20)
      .superRefine((personas, ctx) => {
        const seen = new Set<string>();
        personas.forEach(({ id }, i) => {
          if (ChatPersonaSchema.safeParse(id).success || seen.has(id))
            ctx.addIssue({
              code: "custom",
              message: `Persona id "${id}" is a built-in or duplicate id`,
              path: [i, "id"],
            });
          seen.add(id);
        });
      })
      .optional(),
    /**
     * Caps the chat 3D scene for lower GPU/fan load (30 fps, no antialiasing,
     * freezes after the intro animation). Instant-apply from `/settings`. Default
     * `false`.
     */
    powerSaver: z.boolean().default(false),
    /**
     * The `speakd` voice id chat TTS requests (phase-120 read-aloud button and
     * phase-119b auto-speak). `null` (default) means "let the daemon pick its own
     * default voice" — no override is sent. Set from `/settings`'s voice picker
     * (`GET /api/speech/voices`); an unknown id is the daemon's problem to reject,
     * surfaced at synthesize time as the usual mutation-error toast, not validated
     * here.
     */
    ttsVoice: z.string().min(1).nullable().default(null),
    /**
     * The global run-slot cap (docs/plans/remove-employees.md): at most this many runs
     * started by the task system (single-agent, orchestrator, workflow or loop — one slot
     * per run, however many agents it spawns) are in flight at once; the rest queue. A run
     * holds its slot until a terminal status, including while it awaits an approval. Read
     * live by `RunSlots`. Migrated from the interim `maxWorkingAgents` on read
     * (`SystemConfigStore`).
     */
    maxConcurrentRuns: z.number().int().positive().default(3),
    /**
     * Most file downloads in flight at once, over all providers (each provider has its own,
     * usually lower, cap beneath it). Read live by the download queue: raising it starts queued
     * items at once, lowering it lets running transfers finish.
     */
    maxConcurrentDownloads: z.number().int().positive().default(3),
    /** Folder a download batch is saved to unless it names its own. `~/` = the home folder. */
    defaultDownloadDir: DownloadDirSchema.default("~/Downloads"),
    /**
     * The desktop app watches the clipboard and puts links of supported download services into the
     * link collector. Off by default; the operator's alone (changing it needs the operator token, and
     * the self-API denies it). Only the desktop reads the clipboard, and only links leave it.
     */
    downloadClipboardWatch: z.boolean().default(false),
    /**
     * Roadmap gate-poll heartbeat (ms, 125h) — each tick drives, for every project
     * with a roadmap, `RoadmapGateService.reconcileRunning`/`reconcileAwaitingMerge`
     * (the poll half of the two release signals — a PR merged directly on GitHub
     * still releases its dependents), then runs auto-pickup for every project with
     * `autoPlay: true`. Also paces `PrAutomationService`. `0` disables.
     * Editable from `/settings?tab=runtime`; read live (never cached) via
     * `SystemConfigStore.current()`.
     */
    roadmapTickMs: z.number().int().min(0).default(900_000),
    /**
     * Goal engine heartbeat (ms): each tick walks every enabled goal's instances (cycle,
     * deadline, budget, wake check, planner). A waiting instance costs no model call.
     * `0` disables. Read live via `SystemConfigStore.current()`.
     */
    goalEngineTickMs: z.number().int().min(0).default(60_000),
    /**
     * Activity Dock: how many finished (done/failed) tasks the dock's "Hotové" list
     * shows. Editable from `/settings` (runtime section); default 20.
     */
    dockDoneTasksLimit: z.number().int().min(1).max(100).default(20),
    /**
     * Which CLI runs agent runs and workflow agent stages by default (an agent's own
     * `engine` overrides it). The opencode default is partly reversed: the UI offers both
     * engines. The switch goes through `aiEngineSwitch` (queued until no run is active);
     * the generic `PUT /system/config` never changes this field. See docs/api/ai-engines.md.
     */
    aiEngine: AiEngineSchema.default("opencode"),
    /** Requested engine waiting for all runs to finish; applied by the switch service. Never set by the generic PUT. */
    pendingAiEngine: AiEngineSchema.optional(),
    /**
     * Context fill (% of the model's window) at which each engine auto-compacts a run's
     * conversation. opencode → per-run config `compaction.buffer = (100 - pct)%`;
     * claude → `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`. Tunable from `/settings` (runtime).
     */
    autoCompactPct: z
      .object({
        opencode: AutoCompactPctSchema.default(80),
        claude: AutoCompactPctSchema.default(80),
      })
      .prefault({}),
    /** the model family last picked in Settings (an opencode provider id, see `MODEL_FAMILY_PRESETS`). */
    modelFamily: ModelFamilySchema.default("claude"),
    /** The opencode `provider/model` used when the engine is `opencode` ("" = not chosen). */
    opencodeModel: z.string().default(MODEL_FAMILY_PRESETS.claude.default),
    /**
     * the opencode model each model tier runs on (`haiku`/`sonnet`/`opus`/`fable`
     * → `provider/model[#variant]`). An unmapped tier takes the nearest mapped lower,
     * then higher tier, then `opencodeModel`. See docs/api/ai-engines.md.
     */
    opencodeTierModels: OpencodeTierModelsSchema.default(MODEL_FAMILY_PRESETS.claude.tiers),
    /**
     * O-21: the ZibbyOS header's "CEO" identity and brand name. Both additive and
     * optional (no default here — an absent value reads as `undefined`, not a
     * schema-picked string) because the real default is presentation-layer: the
     * header shows `operatorName ?? "CEO"`, and the shipped `companyName` fallback
     * is `"ZibbyOS"`. Nothing seeds `operatorName` from the git user automatically
     * (that would silently expose git config); the operator sets it once from
     * `/system/settings/general`.
     */
    operatorName: z.string().min(1).optional(),
    companyName: z.string().min(1).optional(),
    /** Operator UI preferences (density, Bridge board layout). */
    ui: UiSettingsSchema.prefault({}),
  })
  .strict();
export type SystemConfig = z.infer<typeof SystemConfigSchema>;
