import { Injectable } from "@nestjs/common";
import type { GateRule } from "@zibby/contracts";
import type { AutopilotAt } from "../autopilot/autopilot.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";

/**
 * The global rule bucket the gate evaluator calls "the floor": every untagged rule
 * of the gate-rules list (the system rules computed from the autonomy actions at a
 * place, the compiled `pushBranches` rules and the operator's own), served as locked
 * `source: "system"` `GateRule`s. Agents can only tighten it (the evaluator takes the
 * strictest bucket). Department-tagged rules are not part of it — they form their own bucket.
 */
@Injectable()
export class PolicyStorageService {
  constructor(private readonly catalog: GateRulesStorageService) {}

  /** The global rules (untagged) at `at` (none = the root, several = the strictest), as locked floor-bucket `GateRule`s. */
  async floor(at?: AutopilotAt): Promise<GateRule[]> {
    return (await this.catalog.list(at))
      .filter((r) => !r.department)
      .map((r) => ({
        id: r.id,
        source: "system",
        locked: true,
        match: r.match,
        decision: r.decision,
        ...(r.resolve ? { resolve: r.resolve } : {}),
      }));
  }
}
