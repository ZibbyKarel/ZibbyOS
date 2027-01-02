import type { BlackboardDomain, BlackboardRecord } from "@zibby/contracts";

/** Who asks. A run's project and domain come from the verified run, never from the agent. */
export type BoardReader =
  | { kind: "operator" }
  | { kind: "run"; projectId?: string; domain: BlackboardDomain };

/**
 * THE isolation rule of the blackboard. Deny by default: the operator sees everything; a run
 * sees only records of its own project, or, without a project, only project-less records of
 * its own domain. Work and personal never cross.
 */
export function mayReadRecord(
  record: Pick<BlackboardRecord, "projectId" | "domain">,
  reader: BoardReader,
): boolean {
  if (reader.kind === "operator") return true;
  if (reader.kind !== "run" || record.domain !== reader.domain) return false;
  return reader.projectId ? record.projectId === reader.projectId : record.projectId === undefined;
}
