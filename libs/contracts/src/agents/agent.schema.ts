import { z } from "zod";
import { AiEngineSchema, ModelTierSchema } from "../ai-providers/ai-providers.schema";
import { AvatarSchema, RiskSchema } from "../common.schema";
import { GateRuleInputSchema } from "../gates/gate.schema";
import { DepartmentIdSchema } from "../departments/department.schema";

/**
 * Allowed shape of an agent `id`. The id doubles as the on-disk file name (and is
 * the agent's name), so it is deliberately restrictive: letters, numbers, `.`,
 * `_` and `-`, never starting or ending with a separator. This rules out path
 * separators (`/`, `\`) and traversal sequences (`..`) at the contract boundary.
 * The storage layer enforces the same rule independently (defense in depth).
 */
export const AGENT_ID_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$/;

export const AgentIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(AGENT_ID_REGEX, "id may only contain letters, numbers, '.', '_' and '-'");

/**
 * The agent's / phase's model TIER (A19), engine-independent: the claude engine
 * passes it as `--model`, opencode maps it via `SystemConfig.opencodeTierModels`.
 */
export const AgentModelSchema = ModelTierSchema;
export type AgentModel = z.infer<typeof AgentModelSchema>;

/** Thinking budget. Mirrors the dashboard's `ThinkingLevel`. */
export const AgentThinkingSchema = z.enum(["high", "medium", "low"]);
export type AgentThinking = z.infer<typeof AgentThinkingSchema>;

/**
 * Full agent entity as returned by the API. On disk each agent is a Markdown file
 * named `<id>.md` with YAML frontmatter and the `instructions` as the Markdown
 * body — the `id` is the file name. The frontmatter carries the structured config
 * the dashboard edits (`name`, `description`, `glyph`, `model`, `thinking`,
 * `tools`, `optionalTools`, `category`); only `id` + `instructions` are required.
 * `category` and `glyph` stay free-form strings on purpose — the closed set lives
 * in the web app, and the API shouldn't 400 on a new value it hasn't shipped yet.
 *
 * `tools` vs `optionalTools`: `tools` are always-on for every run of this agent.
 * `optionalTools` is the CEILING of tool/MCP ids the agent MAY be granted on a
 * per-run basis (e.g. `recall_memory`/`list_entities`) — off by default (today's
 * memory-blind behavior is unchanged when absent/empty), granted only when the
 * classifier proposes it and the operator confirms it, and enforced server-side
 * at dispatch (never trusted from the UI alone).
 */
export const AgentSchema = z.object({
  id: AgentIdSchema,
  name: z.string().min(1).max(256).optional(),
  /**
   * O-03 — a human name for the position ("Kevin", "Stuart"), shown in the UI as
   * `displayName ?? name`. Filling this in is the operator's content, never
   * auto-generated; the slug (`id`/`name`) is never renamed alongside it.
   */
  displayName: z.string().min(1).max(256).optional(),
  /** O-03 — a short job title ("Senior reviewer"), shown next to `displayName`. */
  title: z.string().min(1).max(128).optional(),
  description: z.string().max(512).optional(),
  glyph: z.string().max(64).optional(),
  /** Optional avatar image (data URI or `/avatars/*.png` path) shown in place of the glyph. */
  avatar: AvatarSchema.optional(),
  model: AgentModelSchema.optional(),
  thinking: AgentThinkingSchema.optional(),
  /** Per-agent run engine override; absent = the global `SystemConfig.aiEngine`. */
  engine: AiEngineSchema.optional(),
  /**
   * opencode `provider/model` for this agent; absent = `SystemConfig.opencodeModel`.
   * Ignored on the claude engine (that one uses `model`).
   */
  engineModel: z.string().min(1).optional(),
  tools: z.array(z.string()).optional(),
  /** The ceiling of tool/MCP ids grantable per-run (see docblock above). */
  optionalTools: z.array(z.string()).optional(),
  /**
   * Claude Code plugin directories this agent's runs load (`--plugin-dir`, one per
   * entry; absolute paths).
   * Runs spawn with `--setting-sources ""`, so nothing from ~/.claude/plugins loads
   * ambiently — declare a pinned copy here to get a plugin back. Merged with the
   * project's `plugins` (agent's first).
   */
  plugins: z.array(z.string().min(1)).optional(),
  category: z.string().max(64).optional(),
  /**
   * Approval gate flag. `risk` is a display hint. The `gates` policy engine is the
   * general mechanism; `requires_approval: true` is kept as legacy sugar that
   * desugars to a catch-all `ask:human` rule (so every external-effect action the
   * agent announces mid-run pauses for approval — Variant B). See the runner's
   * `onIntent` and `docs/aproval-gates.md`.
   */
  requires_approval: z.boolean().optional(),
  risk: RiskSchema.optional(),
  /**
   * Phase 3.5 gate policy. An agent's own rules (harden-only over the system
   * floor). `requires_approval` is legacy sugar that desugars to a catch-all
   * `ask:human` rule when `gates` is absent.
   */
  gates: z.array(GateRuleInputSchema).optional(),
  /**
   * Ids of global rules (the "Pravidla schvalování" catalog) linked to this agent.
   * The shared middle policy layer: edited once on the catalog page, applied
   * everywhere it is linked. Distinct from `gates`, which are this agent's own rules.
   */
  gateRuleIds: z.array(z.string()).optional(),
  /**
   * Phase 4c (Agent Factory). `"proposed"` marks a machine-generated candidate
   * agent awaiting the `agent-proposal` Tier-3 approval — absent (or `"active"`)
   * means the agent is a normal, dispatchable catalog entry. Backwards
   * compatible: every agent written before this field existed parses as active.
   */
  status: z.enum(["proposed", "active"]).optional(),
  /**
   * Optional attribution to departments of the federation (NS2 F1a) — which
   * departments "own" this agent for the Roster. Absent is a legitimate state for
   * pre-F1 agents (backfilled by the owner-backfill sweep); write paths (create,
   * and updates that would clear it) require it once seeded — see
   * `agents.controller.ts`.
   */
  departments: z.array(DepartmentIdSchema).optional(),
  instructions: z.string().min(1),
});
export type Agent = z.infer<typeof AgentSchema>;

/** Body accepted by `createAgent` — the full entity (`id` + `instructions` required). */
export const CreateAgentSchema = AgentSchema;
export type CreateAgentInput = z.infer<typeof CreateAgentSchema>;

/**
 * Body accepted by `updateAgent` — every field is optional (partial update), id
 * excluded. `avatar: null` is the explicit "clear" signal: `undefined` can't
 * survive JSON transport (the client dropping the key means "leave unchanged"),
 * so a real removal needs a value that serializes — `null` clears it server-side.
 */
export const UpdateAgentSchema = AgentSchema.omit({ id: true })
  .partial()
  .extend({
    avatar: AvatarSchema.nullable().optional(),
    // `null` clears the per-agent engine override (back to the global engine).
    engine: AiEngineSchema.nullable().optional(),
    engineModel: z.string().min(1).nullable().optional(),
  });
export type UpdateAgentInput = z.infer<typeof UpdateAgentSchema>;
