import type { GlobalGateRule } from "./gate.schema";

const ask = (action: string, name: string, desc: string): GlobalGateRule => ({
  id: `floor-${action}`,
  name,
  desc,
  match: [{ type: "action", action }],
  decision: "ask",
  resolve: { type: "human" },
});

const notify = (action: string, name: string, desc: string): GlobalGateRule => ({
  id: `floor-${action}`,
  name,
  desc,
  match: [{ type: "action", action }],
  decision: "notify",
});

/**
 * The built-in system rules — the former locked `POLICY.md` floor. Their decisions now come
 * from the autonomy actions (`AUTONOMY_ACTIONS`, `ACTION_OF_RULE`): the gate-rules storage
 * computes each one's decision from its action's level at the intent's place on every read,
 * and they are never stored, edited or deleted as rules. The `decision` below is only the
 * fallback when no autopilot is injected (bare unit tests); it matches the built-in action
 * defaults except `pr.merge` (deny here, Manual there: the same decision) and the `notify`
 * entries (`allow` at Auto: both proceed and record). The `floor-` ids are kept stable:
 * approvals and the activity feed reference them.
 */
export const SYSTEM_RULES: GlobalGateRule[] = [
  ask("purchase", "Nákup", "Jakýkoli nákup čeká na tvé potvrzení."),
  ask("payment", "Platba", "Platba odchází až po tvém schválení."),
  ask("git.force_push", "Force push", "Force push přepisuje historii — vždy se zeptá."),
  ask("git.push", "Push", "Push do vzdálené větve se nejdřív zeptá."),
  ask(
    "gh.api_write",
    "Zápis přes GitHub API",
    "Zápis přes GitHub API (labely, nastavení…) potřebuje souhlas.",
  ),
  // Phase 4 — the narrow comment/review class split out of gh.api_write (same default),
  // so autopilot can cover PR comments without touching the rest of the GitHub API.
  ask(
    "gh.pr_comment",
    "Komentář na GitHubu",
    "Komentář, odpověď nebo review na PR čeká na tvůj souhlas.",
  ),
  ask("send_email", "Odeslání e-mailu", "Odeslání e-mailu jde přes tebe."),
  ask("delete", "Mazání", "Mazání se neprovede bez tvého potvrzení."),
  // Off by default (operator call, 2026-10-22): agents mostly rewrite their own files.
  {
    id: "floor-overwrite",
    name: "Přepis souboru",
    desc: "Přepis existujícího souboru proběhne bez ptaní.",
    match: [{ type: "action", action: "overwrite" }],
    decision: "allow",
  },
  ask("move", "Přesun souboru", "Přesun nebo přejmenování souboru čeká na tvé potvrzení."),
  ask(
    "jira.create_issue",
    "Založení Jira issue",
    "Založení Jira issue je zápis ven — čeká na schválení.",
  ),
  ask("spend-past-cap", "Útrata nad rozpočet", "Útrata nad rozpočet projektu se musí schválit."),
  ask("agent.propose_new", "Nový agent", "Aktivace nově navrženého agenta čeká na tebe."),
  ask("deploy", "Deploy", "Nasazení se nikdy nespustí samo."),
  ask("operator.question", "Otázka na tebe", "Otázka agenta na tebe — odpovědět můžeš jen ty."),
  {
    id: "floor-pr.merge",
    name: "Merge PR",
    desc: "Merge PR ZIBBY nikdy neprovede sám.",
    match: [{ type: "action", action: "pr.merge" }],
    decision: "deny",
  },
  notify("channel-reply", "Odpověď do kanálu", "Odpověď do kanálu se pošle a zaloguje."),
  notify("agent.delegate", "Předání subagentovi", "Předání práce subagentovi se jen zaloguje."),
  notify("pr.open", "Otevření PR", "Otevření PR proběhne samo a objeví se v briefingu."),
  // A28 — MCP / connector calls in runs (classified by the approval hook by tool name).
  notify("mcp.read", "Čtení přes MCP", "Čtení přes MCP server nebo konektor se jen zaloguje."),
  ask(
    "mcp.write",
    "Zápis přes MCP",
    "Zápis, odeslání nebo jiná akce přes MCP server či konektor čeká na tvůj souhlas.",
  ),
  // Inline chat approvals: a shell command the gate can't see into (nested shell, eval, `$(…)`,
  // a wrapper prefix, inline interpreter code, a mutating curl). The chat cards it even under
  // `allow`; `deny` here refuses it outright. The run hook emits it too, for a Bash/Task call
  // it could not classify (a classifier exception, an unlexable `bash -c` string).
  ask(
    "shell.opaque",
    "Neprůhledný příkaz v chatu",
    "Příkaz, do kterého gate nevidí (vnořený shell, eval, $(…), curl -X POST…), čeká na tvé schválení.",
  ),
];

export const SYSTEM_RULE_IDS: ReadonlySet<string> = new Set(SYSTEM_RULES.map((r) => r.id));

/** Whether `id` names a built-in system rule (not deletable). */
export function isSystemGateRule(id: string): boolean {
  return SYSTEM_RULE_IDS.has(id);
}
