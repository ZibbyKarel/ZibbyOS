import type { BlackboardDomain } from "@zibby/contracts";

/** A run as the blackboard knows it, derived from its verified run id only. */
export interface BoardRun {
  /** The verified run id: the workflow run id, or `<agentId>_<startedMs>`. */
  runId: string;
  projectId?: string;
  domain: BlackboardDomain;
  agentId: string;
  taskId?: string;
}
