import { z } from "zod";
import { DepartmentIdSchema } from "../departments/department.schema";

/** The four global-library kinds shown at `/system/registries/[kind]` (ZB-11). */
export const RegistryKindSchema = z.enum(["skills", "mcp", "hooks", "commands"]);
export type RegistryKind = z.infer<typeof RegistryKindSchema>;

/**
 * A registry item's "Bound in" department list, keyed by item id.
 *
 * O-09 — derived, read-only, no new FK: a registry item is "bound in" the
 * departments whose agents (or workflows, transitively via their agent) use it.
 * `mcp` bindings are read directly off each active agent's `tools` /
 * `optionalTools` grants (an `mcp__<id>__*` / bare `<id>` entry). `skills`,
 * `hooks` and `commands` carry no per-agent reference at all today — the runner
 * materializes every enabled one into EVERY run (`claude-run-command.service.ts`
 * `buildCatalog` / the hooks/commands materializers) — so their honest derived
 * answer is "every department with at least one active agent", not a
 * per-item subset. See `docs/plans/zibbycorp/OPEN-QUESTIONS.md` O-09.
 */
export const RegistryBindingsSchema = z.object({
  skills: z.record(z.string(), z.array(DepartmentIdSchema)),
  mcp: z.record(z.string(), z.array(DepartmentIdSchema)),
  hooks: z.record(z.string(), z.array(DepartmentIdSchema)),
  commands: z.record(z.string(), z.array(DepartmentIdSchema)),
});
export type RegistryBindings = z.infer<typeof RegistryBindingsSchema>;

/**
 * One registry item a department uses, with WHO uses it: the agent ids (granting
 * agents for an MCP server; the phase agents for a skill) and the department
 * workflows that attach it.
 */
export const DepartmentUsageRefSchema = z.object({
  id: z.string(),
  agentIds: z.array(z.string()),
  workflowIds: z.array(z.string()),
});
export type DepartmentUsageRef = z.infer<typeof DepartmentUsageRefSchema>;

/** An automation whose target resolves to the department (agent, workflow or department). */
export const DepartmentUsageAutomationSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  enabled: z.boolean(),
  via: z.enum(["agent", "workflow", "department"]),
  /** The agent / workflow / department id the automation targets. */
  targetId: z.string(),
});
export type DepartmentUsageAutomation = z.infer<typeof DepartmentUsageAutomationSchema>;

/**
 * `GET /api/departments/:id/usage` — what a department's agents and workflows
 * actually reference, read off the stored definitions (no new record):
 * - `skills`: skill ids attached to the agent phases (`phases[].skills`) of the
 *   department's workflows. Skills materialized into EVERY run are not listed here
 *   (see {@link RegistryBindingsSchema}'s docblock) — nor are hooks/commands, which
 *   have no per-agent reference at all.
 * - `mcp`: MCP server ids granted (`tools`/`optionalTools`) to the department's
 *   active agents.
 * - `automations`: automations targeting a department agent, workflow, or the
 *   department itself (also a `task` automation's @-target).
 * An unknown department id yields empty lists. Integrations stay on `/roster`.
 */
export const DepartmentUsageSchema = z.object({
  skills: z.array(DepartmentUsageRefSchema),
  mcp: z.array(DepartmentUsageRefSchema),
  automations: z.array(DepartmentUsageAutomationSchema),
});
export type DepartmentUsage = z.infer<typeof DepartmentUsageSchema>;
