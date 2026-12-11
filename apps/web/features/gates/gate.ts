import type { Decision, GateRule, MatchCondition, Resolve } from "@zibby/contracts";
import type { IconName, IconTone, TagTone } from "@zibby/design-system";

/**
 * The gate engine (chat 6 — the newest design): a rule is `matcher → decision
 * (→ resolve, only for "ask")`. Risk is a property of (action, args/target,
 * context), not of a tool. The locked system floor (`POLICY.md`) may only be
 * hardened by an agent's own rules. Evaluated top-down; first match wins.
 */

export interface DecisionMeta {
  /** Valid as both a Tag and an Icon tone (the gates board tints column headers with it).
   *  Omitted = neutral: `notify` carries no state colour (amber is reserved for `ask`). */
  tone?: Extract<TagTone, IconTone>;
  icon: IconName;
  cssVar: string;
}

/** allow=quiet, notify=log, ask=GATED (pause→ask), deny=never. */
export const DECISION_META: Record<Decision, DecisionMeta> = {
  allow: { tone: "ok", icon: "check", cssVar: "var(--color-ok)" },
  notify: { icon: "pulse", cssVar: "var(--color-accent)" },
  ask: { tone: "warn", icon: "shield", cssVar: "var(--color-warn)" },
  deny: { tone: "bad", icon: "x", cssVar: "var(--color-bad)" },
};

export type MatchType = MatchCondition["type"];

export const MATCHER_ICON: Record<MatchType, IconName> = {
  tool: "code",
  action: "bolt",
  threshold: "pulse",
  scope: "branch",
  context: "compass",
};

/** What a rule concerns, by the first match condition's action/metric verb (first hit wins). */
const GLYPH_BY_VERB: readonly (readonly [RegExp, IconName])[] = [
  [/purchase|payment|spend|amount/, "dollar"],
  [/^(gh|glab|pr)\b|^pr[._]/, "github"],
  [/^git|merge|branch/, "branch"],
  [/mail|message|reply|chat/, "chat"],
  [/delete|overwrite|move|file/, "file"],
  [/deploy/, "server"],
  [/^agent/, "bot"],
  [/^mcp/, "plug"],
  [/^operator/, "user"],
];

/** The glyph for an action/metric verb. */
export function verbGlyph(verb: string): IconName {
  return GLYPH_BY_VERB.find(([re]) => re.test(verb))?.[1] ?? "shield";
}

/** The glyph a rule badge wears: the concern of its first match condition (file, money, git, …). */
export function ruleGlyph(match: MatchCondition[]): IconName {
  const c = match[0];
  if (!c) return "shield";
  if (c.type === "tool") return "code";
  if (c.type === "context") return "compass";
  if (c.type === "scope") return "branch";
  const verb = c.type === "action" ? c.action : c.metric;
  return verbGlyph(verb);
}

/** A rule's badge text: its name, else the matcher spelled out. */
export function ruleLabel(rule: { name?: string; match: MatchCondition[] }): string {
  if (rule.name) return rule.name;
  const first = rule.match[0];
  if (!first) return "";
  const { lead, pattern } = matchText(first);
  return pattern ? `${lead} → ${pattern}` : lead;
}

export const MATCH_TYPE_ORDER: MatchType[] = ["tool", "action", "threshold", "scope", "context"];

/** A short human string for one match condition (the value is the emphasized part). */
export function matchText(c: MatchCondition): {
  lead: string;
  pattern: string;
} {
  switch (c.type) {
    case "tool":
      return { lead: "tool", pattern: c.tool };
    case "action":
      return { lead: c.action, pattern: c.branch ?? "" };
    case "threshold":
      return { lead: `${c.metric} ${c.op}`, pattern: String(c.value) };
    case "scope":
      return { lead: "scope", pattern: c.scope };
    case "context":
      return { lead: "context", pattern: c.context };
  }
}

/** Flatten a resolve tree into chips + the combining mode (for display). */
export interface ResolveLeaf {
  kind: "human" | "check" | "agent";
  name?: string;
}

export function flattenResolve(r: Resolve | undefined): {
  leaves: ResolveLeaf[];
  mode: "all" | "any";
} {
  if (!r) return { leaves: [], mode: "all" };
  if (r.type === "all")
    return {
      leaves: r.all.flatMap((x) => flattenResolve(x).leaves),
      mode: "all",
    };
  if (r.type === "any")
    return {
      leaves: r.any.flatMap((x) => flattenResolve(x).leaves),
      mode: "any",
    };
  if (r.type === "human") return { leaves: [{ kind: "human" }], mode: "all" };
  if (r.type === "check") return { leaves: [{ kind: "check", name: r.check }], mode: "all" };
  return { leaves: [{ kind: "agent", name: r.agent }], mode: "all" };
}

/** A stable client id for a fresh own-rule (server assigns the real id). */
export function freshRuleId(): string {
  return `own-${Math.random().toString(36).slice(2, 9)}`;
}

export type EditableRule = Pick<GateRule, "id" | "match" | "decision" | "resolve">;
