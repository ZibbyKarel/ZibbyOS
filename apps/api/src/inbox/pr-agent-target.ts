import type { AgentThinking, TaskTarget } from "@zibby/contracts";

/**
 * The PR inbox's single-agent runs: the generic `builder` agent with the job's skills, model and
 * effort, reporting through `report` in the run sandbox. The run is recognised by the field the
 * service stamps on its task (`prRebase` / `prFixCi` / `prCiTriage`), never by this target.
 */
export function prAgentTarget(
  skills: string[],
  thinking: AgentThinking,
  report: string,
): TaskTarget {
  return {
    kind: "agent",
    id: "builder",
    name: "builder",
    glyph: "code",
    skills,
    model: "sonnet",
    thinking,
    report,
  };
}
