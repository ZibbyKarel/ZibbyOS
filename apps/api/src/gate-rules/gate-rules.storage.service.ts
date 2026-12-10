import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Logger, type OnModuleInit, Optional } from "@nestjs/common";
import {
  ACTION_OF_RULE,
  GATE_RULE_ID_REGEX,
  type GlobalGateRule,
  type GlobalGateRuleInput,
  GlobalGateRuleSchema,
  SYSTEM_RULES,
  actionDecision,
  isRetiredRule,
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

/**
 * The id of the catch-all `ask` served in place of the operator's rules while
 * `gate-rules.json` exists but cannot be read or parsed (fail closed): the gate then asks for
 * everything a system rule does not already deny. Computed, never stored.
 */
export const GATE_RULES_UNREADABLE_ID = "floor-gate-rules-unreadable";

/** Whether `id` is computed (a system rule, a compiled branch rule or the unreadable catch-all). */
export function isComputedGateRule(id: string): boolean {
  return (
    isSystemGateRule(id) || id.startsWith(BRANCH_RULE_PREFIX) || id === GATE_RULES_UNREADABLE_ID
  );
}

/** `gate-rules.json` exists but cannot be read, parsed or validated. */
export class GateRulesUnreadableError extends Error {
  constructor(reason: string) {
    super(`gate-rules.json is unreadable or corrupt (${reason}); fix or remove it`);
    this.name = "GateRulesUnreadableError";
  }
}

/**
 * Durable persistence for the global gate rules. `gate-rules.json` holds only the
 * operator's own rules (custom and department-tagged); the built-in {@link SYSTEM_RULES}
 * and one rule per `pushBranches` entry are computed on every read from the autonomy
 * actions at the given place, never stored. A stored copy of a computed or retired id
 * (an older build re-adds them) is ignored on read and dropped on the next write, and a
 * computed id can't be updated or removed here (set it in the autonomy levels). Order only
 * matters inside a department's bucket (first match wins there); the untagged global
 * bucket takes the strictest match. A missing file means no operator rules (a fresh install);
 * an unreadable or corrupt one (a single invalid rule included) fails closed: {@link list}
 * serves the computed rules plus a catch-all `ask` ({@link GATE_RULES_UNREADABLE_ID}) and
 * every write refuses, so the file is never overwritten. Atomic writes.
 */
@Injectable()
export class GateRulesStorageService implements OnModuleInit {
  private readonly dir: string;
  private readonly log = new Logger(GateRulesStorageService.name);
  /** The last read failure, so it is logged once per failure state, not on every read. */
  private unreadable: string | null = null;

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
   * rules in order. An unreadable or corrupt file yields the unreadable catch-all `ask` in
   * place of the stored rules (fail closed), never a throw, so every reader stays gated.
   */
  async list(at: AutopilotAt = {}): Promise<GlobalGateRule[]> {
    return [...this.computed(at), ...(await this.readFile().catch((e) => [this.failClosed(e)]))];
  }

  /** The catch-all `ask` served while the file is unreadable; logged once per failure state. */
  private failClosed(error: unknown): GlobalGateRule {
    const reason = error instanceof Error ? error.message : String(error);
    if (reason !== this.unreadable) {
      this.unreadable = reason;
      this.log.error(`${reason}: every gated action asks until it is fixed`);
    }
    return {
      id: GATE_RULES_UNREADABLE_ID,
      name: "Gate rules unreadable: everything asks",
      desc: reason,
      match: [{ type: "context", context: "*" }],
      decision: "ask",
      resolve: { type: "human" },
      system: true,
    };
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

  /**
   * The stored operator rules; a stored computed id (any shape) or an unedited retired starter
   * rule is ignored. A missing file is `[]`; anything else that fails throws
   * {@link GateRulesUnreadableError}.
   */
  private async readFile(): Promise<GlobalGateRule[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return this.readable([]);
      throw new GateRulesUnreadableError(error instanceof Error ? error.message : String(error));
    }
    const parsed = safeJson(raw);
    if (!Array.isArray(parsed)) throw new GateRulesUnreadableError("not a JSON array");
    const rules: GlobalGateRule[] = [];
    for (const [index, item] of parsed.entries()) {
      const id: unknown = (item as { id?: unknown } | null)?.id;
      if (typeof id === "string" && isComputedGateRule(id)) continue;
      const rule = GlobalGateRuleSchema.safeParse(item);
      if (!rule.success) throw new GateRulesUnreadableError(`rule ${index} is invalid`);
      if (!isRetiredRule(rule.data)) rules.push(rule.data);
    }
    return this.readable(rules);
  }

  /** A successful read clears the failure state (the next failure is logged again). */
  private readable(rules: GlobalGateRule[]): GlobalGateRule[] {
    if (this.unreadable !== null) {
      this.unreadable = null;
      this.log.log("gate-rules.json is readable again");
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
      .filter((rule) => !isComputedGateRule(rule.id) && !isRetiredRule(rule))
      .map((rule) => {
        const copy = { ...rule };
        delete copy.system;
        return copy;
      });
    await writeFileAtomic(this.file, JSON.stringify(stored, null, 2));
  }
}
