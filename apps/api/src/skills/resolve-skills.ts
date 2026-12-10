import type { Skill } from "@zibby/contracts";
import { externalSkillPrompt } from "../external-skills/skill-repo";
import type { SkillsStorageService } from "./skills.storage.service";

/** One skill ready to be injected into a prompt. `dir` is set only for an external skill. */
export interface ResolvedSkill {
  id: string;
  name: string;
  body: string;
  /** Installed folder of an external skill — the session must be granted read access to it. */
  dir?: string;
}

/**
 * The one resolver behind every skill injection (workflow phases, agent runs,
 * chat): `SkillId[]` → ordered `{name, body}` list, own and external skills alike.
 * An unknown id throws `SkillNotFoundError` — a skill is never silently skipped.
 * A repeated id is injected once, at its first position.
 */
export async function resolveSkills(
  store: Pick<SkillsStorageService, "get" | "externalFolder">,
  ids: readonly string[] | undefined,
): Promise<ResolvedSkill[]> {
  const found: Skill[] = [];
  for (const id of new Set(ids)) found.push(await store.get(id));
  return found.map((skill) => {
    const dir = skill.source ? store.externalFolder(skill.id) : undefined;
    return {
      id: skill.id,
      name: skill.name ?? skill.id,
      body: dir ? externalSkillPrompt(skill, dir) : skill.instructions,
      ...(dir ? { dir } : {}),
    };
  });
}

/** The prompt block for a resolved list (`## Skill /<name>` per skill, in order). */
export function skillsPromptSection(skills: readonly { name: string; body: string }[]): string {
  return skills.map((s) => `## Skill /${s.name}\n${s.body}`).join("\n\n");
}
