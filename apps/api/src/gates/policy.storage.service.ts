import { existsSync } from "node:fs";
import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import type { GateRule } from "@zibby/contracts";
import type { AutopilotAt } from "../autopilot/autopilot.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";
import { dataDir } from "../shared/data-dir";

/**
 * The rules the gate evaluator decides with, "the floor": the system rules computed from the
 * autonomy actions at a place plus the compiled `pushBranches` rules, served as locked
 * `source: "system"` `GateRule`s. It is the only rule source.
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

  /** The rules at `at` (none = the root, several = the strictest), as locked `GateRule`s. */
  async floor(at?: AutopilotAt): Promise<GateRule[]> {
    return (await this.catalog.list(at)).map((r) => ({
      id: r.id,
      source: "system",
      locked: true,
      match: r.match,
      decision: r.decision,
      ...(r.resolve ? { resolve: r.resolve } : {}),
    }));
  }
}
