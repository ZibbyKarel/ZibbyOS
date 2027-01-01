import { appContract } from "@zibby/contracts";

/** Tier 1 (`read`, silent) or Tier 2 (`write`, act-then-report via activity). */
export type SelfApiTier = "read" | "write";

/** One allowlisted ts-rest route, resolved against the contract. */
export interface SelfApiOperation {
  /** `<router>.<route>`, the id the model passes to `api_call`. */
  name: string;
  router: string;
  route: string;
  tier: SelfApiTier;
  method: string;
  /** Full path including the contract's `/api` prefix. */
  path: string;
  summary: string;
  /** `:param` names parsed from {@link path}, in order. */
  pathParams: readonly string[];
  /** Body keys the call may set (top level). Unset = unrestricted. Enforced by the executor. */
  allowKeys?: readonly string[];
  /** Dot paths (e.g. `config.baseUrl`) the body must not contain. Enforced by the executor. */
  denyPaths?: readonly string[];
  /** Top-level body keys the executor sets/overwrites before the call. Validated against the body schema at build time. */
  forceBody?: Readonly<Record<string, unknown>>;
  /** Top-level body keys the executor shallow-merges onto the current value (from {@link currentOp}) — the update services replace them whole. */
  mergeOnto?: readonly string[];
  /** Read op (same router) returning the current entity: for {@link mergeOnto}, and the
   *  snapshot and re-check of a gated change. */
  currentOp?: string;
  /** Top-level body keys that apply at once only in the operator's interactive turn; from any
   *  other turn the whole call waits for a `self-api-edit` approval. */
  proposeKeys?: readonly string[];
  /** A create: from a non-interactive turn it waits for approval. The id is `body.id`. */
  create?: true;
  /** The explicit opt-in for a DELETE route: snapshotted first, and from a non-interactive
   *  turn always behind approval. */
  destructive?: true;
  /** The route's raw zod schemas (or ts-rest plain types) for `api_describe_operation`. */
  schemas: { query?: unknown; body?: unknown };
}

/** A bare tier, or a tier plus a body policy (Law 1: route names alone can be bypassed via body fields). */
export type SelfApiEntry =
  | SelfApiTier
  | {
      tier: SelfApiTier;
      allowKeys?: readonly string[];
      denyPaths?: readonly string[];
      forceBody?: Readonly<Record<string, unknown>>;
      mergeOnto?: readonly string[];
      currentOp?: string;
      proposeKeys?: readonly string[];
      create?: true;
      destructive?: true;
    };

export type SelfApiAllowlist = Readonly<Record<string, Readonly<Record<string, SelfApiEntry>>>>;

/** Presentation keys of a project the chat may edit (companyId is create-only: unlinking drops the company budget) — never policy, budget, commands, env, plugins. */
const PROJECT_SAFE_KEYS = [
  "name",
  "desc",
  "category",
  "web",
  "logo",
  "identity",
  "teamId",
] as const;

/** Every key of a workflow but its id: what a chat create may set (engine pins are refused by value). */
const WORKFLOW_BODY_KEYS = [
  "phases",
  "outputs",
  "instructions",
  "budget",
  "complexity",
  "advisor",
  "requires",
  "project",
] as const;

/** Removes an entity: see {@link SelfApiOperation.destructive}. */
const remove = (currentOp: string): SelfApiEntry => ({
  tier: "write",
  destructive: true,
  currentOp,
});

/**
 * Everything the chat may do to ZIBBY's own API. Explicit on purpose: a new endpoint
 * is NOT reachable until it is listed here with a tier. A DELETE route needs the explicit
 * `destructive` opt-in, and is only listed when the proposal record can keep a copy of all it
 * removes or it removes only the entity's own files (so not projects: secrets and vault note;
 * not integrations: credentials). Nothing that starts/stops execution (dispatch stays `create_task`, which
 * carries the mention/attachment routing), nothing that touches secrets.
 */
export const SELF_API_ALLOWLIST: SelfApiAllowlist = {
  tasks: {
    // POST but read tier: side-effect free, only costs model tokens.
    classifyTask: "read",
    listScheduledTasks: "read",
    getTaskParents: "read",
    getTask: "read",
  },
  taskRuns: {
    listTaskRuns: "read",
    listArchivedTaskRuns: "read",
    getArchivedTaskRunCounts: "read",
    getTaskRun: "read",
    getTaskRunLogs: "read",
    getTaskRunStageLogs: "read",
    getTaskRunArtifact: "read",
    assignTaskRunProject: "write",
  },
  workflows: {
    listWorkflows: "read",
    getWorkflow: "read",
    createWorkflow: {
      tier: "write",
      create: true,
      currentOp: "workflows.getWorkflow",
      allowKeys: ["id", "name", "avatar", "desc", "department", ...WORKFLOW_BODY_KEYS],
    },
    // The body (phases carry shell commands and checkpoints, budget is a spend cap) waits for
    // approval unless the turn is interactive.
    updateWorkflow: {
      tier: "write",
      allowKeys: ["name", "avatar", "desc", "department"],
      proposeKeys: WORKFLOW_BODY_KEYS,
      currentOp: "workflows.getWorkflow",
    },
    deleteWorkflow: remove("workflows.getWorkflow"),
  },
  // `tools`/`optionalTools`/`plugins` are permission grants (never from chat), `status` is the
  // agent-proposal gate's, engine pins need the operator token, `risk` is the operator's.
  agents: {
    listAgents: "read",
    searchAgents: "read",
    getAgent: "read",
    createAgent: {
      tier: "write",
      create: true,
      currentOp: "agents.getAgent",
      allowKeys: [
        "id",
        "name",
        "displayName",
        "title",
        "description",
        "glyph",
        "avatar",
        "category",
        "departments",
        "instructions",
        "model",
        "thinking",
      ],
    },
    updateAgent: {
      tier: "write",
      allowKeys: ["name", "description", "glyph", "avatar", "category", "departments"],
      proposeKeys: ["instructions", "model", "thinking"],
      currentOp: "agents.getAgent",
    },
    deleteAgent: remove("agents.getAgent"),
  },
  skills: {
    listSkills: "read",
    searchSkills: "read",
    getSkill: "read",
    createSkill: {
      tier: "write",
      create: true,
      currentOp: "skills.getSkill",
      allowKeys: ["id", "name", "desc", "glyph", "category", "instructions"],
    },
    updateSkill: {
      tier: "write",
      allowKeys: ["name", "desc", "glyph", "category"],
      proposeKeys: ["instructions"],
      currentOp: "skills.getSkill",
    },
    deleteSkill: remove("skills.getSkill"),
  },
  workflowRuns: { listWorkflowRuns: "read" },
  companies: {
    listCompanies: "read",
    searchCompanies: "read",
    getCompany: "read",
    // `budget` (spend caps) is operator-only.
    createCompany: {
      tier: "write",
      allowKeys: ["id", "name", "desc", "people"],
      denyPaths: ["people.vip"],
    },
    updateCompany: {
      tier: "write",
      allowKeys: ["name", "desc", "people"],
      // `people` is replaced whole on update, so an edit would wipe vip flags: operator-only.
      denyPaths: ["people"],
    },
    deleteCompany: remove("companies.getCompany"),
  },
  teams: {
    listTeams: "read",
    searchTeams: "read",
    getTeam: "read",
    createTeam: "write",
    updateTeam: "write",
    // Only a team without a knowledge base (the proposal service refuses the rest).
    deleteTeam: remove("teams.getTeam"),
  },
  projects: {
    listProjects: "read",
    searchProjects: "read",
    getProject: "read",
    getProjectProfile: "read",
    getResolvedProject: "read",
    getProjectLocalState: "read",
    getProjectPrs: "read",
    // Not allowed: budget, env, plugins, prOpenMode.
    createProject: {
      tier: "write",
      allowKeys: ["id", "path", "gitRemote", "companyId", ...PROJECT_SAFE_KEYS],
      denyPaths: ["identity.people.vip"],
    },
    updateProject: {
      tier: "write",
      allowKeys: PROJECT_SAFE_KEYS,
      // `identity` is replaced whole on update: merged onto the current one, and `people`
      // (whose `vip` flag marks inbox items) stays the operator's.
      denyPaths: ["identity.people"],
      mergeOnto: ["identity"],
      currentOp: "projects.getProject",
    },
    cloneProject: "write",
  },
  automations: {
    listAutomations: "read",
    searchAutomations: "read",
    getAutomation: "read",
    // Trigger/target stay editable. Signal triggers dispatch at once unless approval is "ask",
    // and the cron scheduler ignores approval entirely — so the executor forces "ask" AND
    // disabled: a chat-touched automation stays off until the operator enables it in the UI.
    // Tool grants are the gate's.
    createAutomation: {
      tier: "write",
      forceBody: { approval: "ask", enabled: false },
      denyPaths: ["target.toolGrants", "engine", "engineModel"],
    },
    updateAutomation: {
      tier: "write",
      forceBody: { approval: "ask", enabled: false },
      denyPaths: ["target.toolGrants", "engine", "engineModel"],
    },
    deleteAutomation: remove("automations.getAutomation"),
  },
  goals: {
    listGoals: "read",
    getGoal: "read",
    // Goals start work on their own, so a chat-created goal is forced off until the operator
    // enables it in the UI; `ceiling` (the autonomy filter) is the operator's. Update may not
    // flip `enabled` either. No merge grant (denied above); a delete keeps a copy of
    // the definition, state, timeline and director data (see the proposal service).
    createGoal: { tier: "write", forceBody: { enabled: false }, denyPaths: ["ceiling"] },
    updateGoal: { tier: "write", denyPaths: ["ceiling", "enabled"] },
    deleteGoal: remove("goals.getGoal"),
  },
  integrations: {
    listIntegrations: "read",
    getIntegration: "read",
    createIntegration: "write",
    // Hosts/ports: repointing them would send the stored credential to another endpoint.
    // `config` is replaced whole on update, so it is merged onto the current one.
    // Ownership (companyId) is operator-only: re-owning moves the credential.
    updateIntegration: {
      tier: "write",
      allowKeys: ["name", "enabled", "config"],
      mergeOnto: ["config"],
      currentOp: "integrations.getIntegration",
      denyPaths: [
        "config.kind",
        "config.baseUrl",
        "config.imapHost",
        "config.imapPort",
        "config.smtpHost",
        "config.smtpPort",
      ],
    },
    testIntegration: "write",
  },
  system: {
    getConfig: "read",
    // Whole-document PUT: the executor merges the chat's partial body onto the current config
    // (omitted keys keep their value). Every runtime switch is chat-writable (operator, 2026-10-09)
    // except the persona: it becomes every chat turn's system prompt, the ungated interactive
    // session's too, so a remote turn must not set it (security audit lead 10).
    // The download knobs decide where approved files land, how many run and whether the desktop watches
    // the clipboard: the operator's.
    putConfig: {
      tier: "write",
      denyPaths: [
        "customPersonas",
        "chatPersona",
        "defaultDownloadDir",
        "maxConcurrentDownloads",
        "downloadClipboardWatch",
      ],
    },
  },
  machine: { getMachineConfig: "read", updateMachineConfig: "write" },
  // Read and file tickets only. Starting them from the chat goes through a `roadmap-plan`
  // approval (`propose_roadmap_plan`); play/restart/decide routes are denied below.
  roadmap: {
    getRoadmapBoard: "read",
    listRoadmapItems: "read",
    getRoadmapItem: "read",
    getRoadmapConfig: "read",
    createRoadmapItem: {
      tier: "write",
      allowKeys: ["level", "name", "description", "parentId", "dependsOn", "assignee", "priority"],
    },
    updateRoadmapItem: {
      tier: "write",
      allowKeys: ["name", "description", "level", "parentId", "dependsOn", "assignee", "priority"],
    },
  },
};

/**
 * Law 1 floor: routers/routes the self-API can never reach, whatever the allowlist
 * says. These are the gate itself (rules, mandate, budget, approvals), secrets, the
 * autonomy profile, irreversible/outward actions and execution triggers. Checked at
 * build (= boot) time so a bad allowlist edit fails loudly instead of shipping.
 */
const DENIED_ROUTERS = new Set([
  "gates",
  "gateRules",
  "mandate",
  "budget",
  "approvals",
  // Phase 4 — autonomy ON is operator-token only; OFF has its own chat tool.
  "autonomy",
  "self",
  "selfKnowledge",
  "mcpServers",
  "chat",
  "security",
  // Downloads start only through the operator's approval or the operator's own add (the UI, or an
  // interactive chat turn); the chat proposes and lists them with its own tools
  // (`propose_downloads`, `list_downloads`).
  "downloads",
  // Credentials of download providers.
  "downloadAccounts",
  // The link collector: what the operator copied, and only the operator's desktop may add to it.
  "downloadCollector",
  // The instance token itself (todo-39): the chat must never read or mint it.
  "instanceAuth",
]);
const DENIED_ROUTES = new Set([
  "integrations.setCredentials",
  "integrations.deleteCredentials",
  "projects.setProjectSecrets",
  "projects.deleteProjectSecrets",
  "projects.updateProjectProfile",
  "projects.mergeProjectPr",
  "projects.closeProjectPr",
  "projects.setProjectPrDraft",
  // The merge grant: operator-token only, never chat-writable (Law 3 exception).
  "goals.setGoalMergeGrant",
  "goals.clearGoalMergeGrant",
  "tasks.createTask",
  "automations.triggerAutomation",
  "taskRuns.stopTaskRun",
  "taskRuns.resumeTaskRun",
  // Starting, overriding or deciding roadmap work, and its automation switches.
  "roadmap.playRoadmapItem",
  "roadmap.playRoadmapItems",
  "roadmap.overrideRoadmapItem",
  "roadmap.restartRoadmapItem",
  "roadmap.resumeRoadmapItem",
  "roadmap.acceptRoadmapItem",
  "roadmap.closeRoadmapItem",
  "roadmap.reopenRoadmapItem",
  "roadmap.putRoadmapConfig",
]);

interface RouteShape {
  method: string;
  path: string;
  summary?: string;
  query?: unknown;
  body?: unknown;
}

function isRouteShape(value: unknown): value is RouteShape {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.method === "string" && typeof v.path === "string";
}

/** Collect every object shape reachable by unwrapping optional/pipe/union wrappers. */
function objectShapes(schema: unknown, depth = 0): Record<string, unknown>[] {
  if (typeof schema !== "object" || schema === null || depth > 8) return [];
  const s = schema as { shape?: unknown; _def?: Record<string, unknown> };
  if (typeof s.shape === "object" && s.shape !== null) return [s.shape as Record<string, unknown>];
  const def = s._def ?? {};
  const next: unknown[] = [def.innerType, def.in, def.schema, def.element];
  if (Array.isArray(def.options)) next.push(...def.options);
  return next.flatMap((n) => objectShapes(n, depth + 1));
}

/** Throw unless every dot path exists in at least one variant of the body schema. */
function assertPathsExist(name: string, body: unknown, paths: readonly string[], what: string) {
  for (const path of paths) {
    let level: unknown[] = [body];
    for (const seg of path.split(".")) {
      level = level.flatMap((l) => objectShapes(l).flatMap((sh) => (seg in sh ? [sh[seg]] : [])));
      if (level.length === 0)
        throw new Error(`self-api: ${name} ${what} "${path}" is not in its body`);
    }
  }
}

/** Throw unless every forceBody key exists in the body and its value parses against that field. */
function assertForceBody(name: string, body: unknown, force: Readonly<Record<string, unknown>>) {
  const shapes = objectShapes(body);
  for (const [key, value] of Object.entries(force)) {
    const fields = shapes.flatMap((sh) => (key in sh ? [sh[key]] : []));
    const ok = fields.some((f) => {
      const parse = (f as { safeParse?: (v: unknown) => { success: boolean } }).safeParse;
      return typeof parse === "function" && parse.call(f, value).success;
    });
    if (!ok)
      throw new Error(`self-api: ${name} forceBody "${key}" is not a valid body field value`);
  }
}

/** Resolve the allowlist against the contract; throws on any denied or unknown entry, and on a
 *  DELETE route that is not marked `destructive`. */
export function buildSelfApiCatalog(
  contract: Record<string, unknown> = appContract,
  allow: SelfApiAllowlist = SELF_API_ALLOWLIST,
): ReadonlyMap<string, SelfApiOperation> {
  const out = new Map<string, SelfApiOperation>();
  for (const [router, routes] of Object.entries(allow)) {
    for (const [route, entry] of Object.entries(routes)) {
      const {
        tier,
        allowKeys,
        denyPaths,
        forceBody,
        mergeOnto,
        currentOp,
        proposeKeys,
        create,
        destructive,
      }: Exclude<SelfApiEntry, SelfApiTier> & {
        tier: SelfApiTier;
      } = typeof entry === "string" ? { tier: entry } : entry;
      const name = `${router}.${route}`;
      if (DENIED_ROUTERS.has(router) || DENIED_ROUTES.has(name)) {
        throw new Error(`self-api: ${name} is denied (Law 1 floor) and cannot be allowlisted`);
      }
      const routerDef = contract[router];
      const def =
        typeof routerDef === "object" && routerDef !== null
          ? (routerDef as Record<string, unknown>)[route]
          : undefined;
      if (!isRouteShape(def)) throw new Error(`self-api: unknown route ${name}`);
      if (def.method === "DELETE" && !destructive)
        throw new Error(`self-api: ${name} is a DELETE route`);
      if (destructive && def.method !== "DELETE")
        throw new Error(`self-api: ${name} is marked destructive but is not a DELETE route`);
      if (destructive && !currentOp)
        throw new Error(`self-api: ${name} destructive requires currentOp`);
      if (create && !currentOp) throw new Error(`self-api: ${name} create requires currentOp`);
      if (proposeKeys) {
        if (!currentOp) throw new Error(`self-api: ${name} proposeKeys requires currentOp`);
        assertPathsExist(name, def.body, proposeKeys, "proposeKeys entry");
        const both = proposeKeys.find((k) => allowKeys?.includes(k));
        if (both)
          throw new Error(`self-api: ${name} "${both}" is in both allowKeys and proposeKeys`);
      }
      if (allowKeys) assertPathsExist(name, def.body, allowKeys, "allowKeys entry");
      if (forceBody) assertForceBody(name, def.body, forceBody);
      if (denyPaths) assertPathsExist(name, def.body, denyPaths, "denyPaths entry");
      if (mergeOnto) {
        if (!currentOp) throw new Error(`self-api: ${name} mergeOnto requires currentOp`);
        assertPathsExist(name, def.body, mergeOnto, "mergeOnto entry");
      }
      out.set(name, {
        name,
        router,
        route,
        tier,
        ...(allowKeys && { allowKeys }),
        ...(denyPaths && { denyPaths }),
        ...(forceBody && { forceBody }),
        ...(mergeOnto && { mergeOnto }),
        ...(currentOp && { currentOp }),
        ...(proposeKeys && { proposeKeys }),
        ...(create && { create }),
        ...(destructive && { destructive }),
        method: def.method,
        path: def.path,
        summary: def.summary ?? name,
        pathParams: [...def.path.matchAll(/:(\w+)/g)].flatMap((m) => (m[1] ? [m[1]] : [])),
        schemas: { query: def.query, body: def.body },
      });
    }
  }
  for (const op of out.values()) {
    if (!op.currentOp) continue;
    const cur = out.get(op.currentOp);
    if (!cur || cur.tier !== "read" || cur.router !== op.router) {
      throw new Error(
        `self-api: ${op.name} currentOp "${op.currentOp}" is not a read op on ${op.router}`,
      );
    }
  }
  return out;
}
