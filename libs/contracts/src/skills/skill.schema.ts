import { z } from "zod";
import { AgentIdSchema } from "../agents/agent.schema";
import { RiskSchema } from "../common.schema";
import { SkillSourceSchema } from "./external-skill.schema";

/**
 * A skill is the same on-disk shape as an agent — a `SKILL.md` file with YAML
 * frontmatter plus a Markdown body — close to the user-skills under
 * `/mnt/skills/user`. The id doubles as the file name, so it reuses the agent id
 * rules (filename-safe, no traversal). Unifies with the dashboard's `Skill`
 * (`id, name, glyph, desc`); `instructions` is the Markdown body. `desc`/`glyph`
 * stay free-form for the same reason agents' do — the closed set lives in the app.
 */
export const SkillIdSchema = AgentIdSchema;

export const SkillSchema = z.object({
  id: SkillIdSchema,
  name: z.string().min(1).optional(),
  glyph: z.string().optional(),
  desc: z.string().optional(),
  /**
   * Functional category grouping the skill catalog. Links to the skill taxonomy
   * (`GET /api/skills/categories`) by name; free-form for the same reason agents'
   * is — the closed set lives in the web app, so the API won't 400 on a new value.
   */
  category: z.string().optional(),
  /** Display-only flag (never read by the gate); `risk` is a display hint. */
  requires_approval: z.boolean().optional(),
  risk: RiskSchema.optional(),
  instructions: z.string().min(1),
  /** Set only on a skill installed from a GitHub repo — such a skill is read-only. */
  source: SkillSourceSchema.optional(),
});
export type Skill = z.infer<typeof SkillSchema>;

/** Body accepted by `createSkill` — full entity (`id` + `instructions` required). */
export const CreateSkillSchema = SkillSchema.omit({ source: true });
export type CreateSkillInput = z.infer<typeof CreateSkillSchema>;

/** Body accepted by `updateSkill` — every field optional (partial), id excluded. */
export const UpdateSkillSchema = SkillSchema.omit({ id: true, source: true }).partial();
export type UpdateSkillInput = z.infer<typeof UpdateSkillSchema>;
