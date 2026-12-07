import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, type OnModuleInit, Optional } from "@nestjs/common";
import {
  ACTION_OF_RULE,
  GATE_RULE_ID_REGEX,
  type GlobalGateRule,
  type GlobalGateRuleInput,
  GlobalGateRuleSchema,
  RETIRED_RULE_IDS,
  SYSTEM_RULES,
  actionDecision,
  isSystemGateRule,
  resolveActionLevel,
} from "@zibby/contracts";
import { type AutopilotAt, AutopilotService } from "../autopilot/autopilot.service";
import { collisionResistantId, ensureDir, safeJson, writeFileAtomic } from "../shared/file-storage";
import {
  GateRuleNotFoundError,
  InvalidGateRuleIdError,
  SystemGateRuleError,
} from "./gate-rules.errors";

/** DI token carrying the absolute path of the directory that holds the catalog file. */
export const GATE_RULES_DIR = "GATE_RULES_DIR";

const FILE = "gate-rules.json";

/**
 * The compiled branch rules' id prefix: one `floor-git.push.branch-<sanitized>` per
 * `pushBranches` entry. Like a system id, it is computed on every read and never stored.
 */
const BRANCH_RULE_PREFIX = "floor-git.push.branch-";

/** Whether `id` is computed from the autonomy actions (a system rule or a compiled branch rule). */
export function isComputedGateRule(id: string): boolean {
  return isSystemGateRule(id) || id.startsWith(BRANCH_RULE_PREFIX);
}

/**
 * Durable persistence for the global gate rules. `gate-rules.json` holds only the
 * operator's own rules (custom and department-tagged); the built-in {@link SYSTEM_RULES}
 * and one rule per `pushBranches` entry are computed on every read from the autonomy
 * actions at the given place, never stored. A stored copy of a computed or retired id
 * (an older build re-adds them) is ignored on read and dropped on the next write, and a
 * computed id can't be updated or removed here (set it in the autonomy levels). Order only
 * matters inside a department's bucket (first match wins there); the untagged global
 * bucket takes the strictest match. Tolerant parse (a single corrupt rule is dropped,
 * never fatal) and atomic writes, mirroring the other file-backed stores.
 */
@Injectable()
export class GateRulesStorageService implements OnModuleInit {
  private readonly dir: string;

  constructor(
    @Inject(GATE_RULES_DIR) dir: string,
    // Optional so unit tests can `new GateRulesStorageService(dir)`: absence = the
    // `SYSTEM_RULES` fallback decisions and no branch rules.
    @Optional() private readonly autopilot?: AutopilotService,
  ) {
    this.dir = path.resolve(dir);
  }

  async onModuleInit(): Promise<void> {
    await ensureDir(this.dir);
  }

  /**
   * The whole list: the system rules (flagged `system: true`) with their decision at `at`
   * (none = the root, several = the strictest), the compiled branch rules, then the stored
   * rules in order. A single malformed stored rule is skipped, not fatal.
   */
  async list(at: AutopilotAt = {}): Promise<GlobalGateRule[]> {
    return [...this.computed(at), ...(await this.readFile())];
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

  /** The stored operator rules; a stored computed or retired id is ignored. */
  private async readFile(): Promise<GlobalGateRule[]> {
    const raw = await fs.readFile(this.file, "utf8").catch(() => null);
    const parsed = raw === null ? null : safeJson(raw);
    if (!Array.isArray(parsed)) return [];
    const rules: GlobalGateRule[] = [];
    for (const item of parsed) {
      const rule = GlobalGateRuleSchema.safeParse(item);
      if (rule.success && !isComputedGateRule(rule.data.id) && !RETIRED_RULE_IDS.has(rule.data.id))
        rules.push(rule.data);
    }
    return rules;
  }

  /** Append a new rule to the catalog; the server assigns a stable, unique id. */
  async create(input: GlobalGateRuleInput): Promise<GlobalGateRule> {
    const rules = await this.readFile();
    const rule: GlobalGateRule = { ...input, id: collisionResistantId("gr") };
    await this.persist([...rules, rule]);
    return rule;
  }

  /** Replace a rule's editable core in place (keeps its id and position). */
  async update(id: string, input: GlobalGateRuleInput): Promise<GlobalGateRule> {
    this.assertValidId(id);
    if (isComputedGateRule(id)) throw new SystemGateRuleError(id);
    const rules = await this.readFile();
    const index = rules.findIndex((r) => r.id === id);
    if (index === -1) throw new GateRuleNotFoundError(id);
    const updated: GlobalGateRule = { ...input, id };
    const next = [...rules];
    next[index] = updated;
    await this.persist(next);
    return updated;
  }

  /** Remove a rule from the catalog. A computed rule can't be removed (set it in the autonomy levels). */
  async remove(id: string): Promise<void> {
    this.assertValidId(id);
    if (isComputedGateRule(id)) throw new SystemGateRuleError(id);
    const rules = await this.readFile();
    if (!rules.some((r) => r.id === id)) throw new GateRuleNotFoundError(id);
    await this.persist(rules.filter((r) => r.id !== id));
  }

  /**
   * Reorder the catalog by a full list of ids. `ids` must be a permutation of the
   * current ids — a mismatch (missing/extra/unknown id) is rejected so a stale
   * client can never silently drop or duplicate a rule.
   */
  async reorder(ids: string[]): Promise<GlobalGateRule[] | null> {
    const rules = await this.list();
    if (ids.length !== rules.length) return null;
    const byId = new Map(rules.map((r) => [r.id, r]));
    const next: GlobalGateRule[] = [];
    for (const id of ids) {
      const rule = byId.get(id);
      if (!rule || next.includes(rule)) return null;
      next.push(rule);
    }
    await this.persist(next);
    return next;
  }

  private get file(): string {
    return path.join(this.dir, FILE);
  }

  private assertValidId(id: string): void {
    if (!GATE_RULE_ID_REGEX.test(id)) throw new InvalidGateRuleIdError(id);
  }

  private async persist(rules: GlobalGateRule[]): Promise<void> {
    await ensureDir(this.dir);
    // Computed and retired rules are never stored; `system` is derived, never stored.
    const stored = rules
      .filter((rule) => !isComputedGateRule(rule.id) && !RETIRED_RULE_IDS.has(rule.id))
      .map((rule) => {
        const copy = { ...rule };
        delete copy.system;
        return copy;
      });
    await writeFileAtomic(this.file, JSON.stringify(stored, null, 2));
  }
}
