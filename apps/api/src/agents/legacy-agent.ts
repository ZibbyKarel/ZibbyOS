import { LEGACY_AGENT_MAP } from "@zibby/contracts";

/**
 * Persisted data may name an agent that was folded into a generic one (see
 * `LEGACY_AGENT_MAP`). When `id` is not a stored agent but is in the map, returns the
 * absorbing agent with the old id's skill prepended; otherwise returns the inputs unchanged.
 */
export async function resolveLegacyAgent(
  agents: { get(id: string): Promise<unknown> },
  id: string,
  skills?: string[],
): Promise<{ id: string; skills?: string[] }> {
  const legacy = LEGACY_AGENT_MAP[id];
  if (
    !legacy ||
    (await agents.get(id).then(
      () => true,
      () => false,
    ))
  )
    return { id, skills };
  return { id: legacy.agent, skills: [legacy.skill, ...(skills ?? [])].slice(0, 8) };
}
