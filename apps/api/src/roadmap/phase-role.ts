export type PhaseRole = "review" | "testing" | "work";

// ponytail: known test skills; add a phase field if recipes outgrow it
export const TESTING_SKILLS: ReadonlySet<string> = new Set([
  "test-automator",
  "qa-expert",
  "ui-ux-tester",
  "e2e-testing",
]);

/** What a workflow phase does to a ticket. Only a gate (`qualify`) counts as review or testing. */
export function phaseRole(phase: { qualify?: boolean; skills?: string[] } | undefined): PhaseRole {
  if (!phase?.qualify) return "work";
  return phase.skills?.some((skill) => TESTING_SKILLS.has(skill)) ? "testing" : "review";
}
