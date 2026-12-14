import { Injectable, Optional } from "@nestjs/common";
import {
  ACTION_OF_RULE,
  type GlobalGateRule,
  SYSTEM_RULES,
  actionDecision,
  resolveActionLevel,
} from "@zibby/contracts";
import { type AutopilotAt, AutopilotService } from "../autopilot/autopilot.service";

/**
 * The compiled branch rules' id prefix: one `floor-git.push.branch-<sanitized>` per
 * `pushBranches` entry. Like a system id, it is computed on every read and never stored.
 */
const BRANCH_RULE_PREFIX = "floor-git.push.branch-";

/**
 * The gate rules, computed on every read from the autonomy actions at a place: the built-in
 * {@link SYSTEM_RULES} with their decision at that place plus one rule per `pushBranches` entry.
 * Nothing is stored or read from disk: `gate-rules.json` is no longer consulted at runtime (only
 * the autopilot service's one-shot migration reads it, once, when `autonomy-actions.json` is
 * missing). Without an injected autopilot (bare unit tests) the system rules keep their fallback
 * decisions and there are no branch rules.
 */
@Injectable()
export class GateRulesStorageService {
  constructor(@Optional() private readonly autopilot?: AutopilotService) {}

  /** The whole list at `at` (none = the root, several = the strictest). */
  async list(at: AutopilotAt = {}): Promise<GlobalGateRule[]> {
    return this.computed(at);
  }

  private computed(at: AutopilotAt): GlobalGateRule[] {
    const actions = this.autopilot?.actions();
    const system = SYSTEM_RULES.map((rule): GlobalGateRule => {
      const action = ACTION_OF_RULE[rule.id];
      if (!actions || !action) return { ...rule, system: true };
      const { id, name, desc, match } = rule;
      const decision = actionDecision(resolveActionLevel(actions, action, at));
      return { id, name, desc, match, ...decision, system: true };
    });
    // A branch entry compiles to a floor rule; strictest-in-floor makes it min(push, entry).
    const ids = new Set<string>();
    const branches = Object.entries(actions?.pushBranches ?? {}).map(
      ([branch, level]): GlobalGateRule => {
        // Ids allow only `[a-zA-Z0-9._-]` and 128 characters; `a/b` and `a_b` sanitize alike,
        // so a suffix keeps both and neither entry is lost.
        const base = `${BRANCH_RULE_PREFIX}${branch.replace(/[^a-zA-Z0-9._-]/g, "_")}`.slice(
          0,
          120,
        );
        let id = base;
        for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
        ids.add(id);
        return {
          id,
          name: `Push: ${branch}`,
          match: [{ type: "action", action: "git.push", branch }],
          ...actionDecision(level),
          system: true,
        };
      },
    );
    return [...system, ...branches];
  }
}
