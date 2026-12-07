import { existsSync } from "node:fs";
import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import type { GateRule } from "@zibby/contracts";
import type { AutopilotAt } from "../autopilot/autopilot.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";
import { dataDir } from "../shared/data-dir";

/**
 * The global rule bucket the gate evaluator calls "the floor": every untagged rule
 * of the gate-rules list (the system rules computed from the autonomy actions at a
 * place, the compiled `pushBranches` rules and the operator's own), served as locked
 * `source: "system"` `GateRule`s. Agents can only tighten it (the evaluator takes the
 * strictest bucket). Department-tagged rules are not part of it — they form their own bucket.
 */
@Injectable()
export class PolicyStorageService implements OnModuleInit {
  constructor(private readonly catalog: GateRulesStorageService) {}

  /** The POLICY.md migration is gone: a leftover file's decisions are no longer read, so say so. */
  onModuleInit(): void {
    if (existsSync(dataDir("POLICY.md")))
      new Logger(PolicyStorageService.name).warn(
        "POLICY.md is no longer read: set its decisions in the autonomy levels",
      );
  }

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
