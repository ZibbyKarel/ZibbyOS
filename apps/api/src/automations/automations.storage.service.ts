import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  AGENT_ID_REGEX,
  type Automation,
  AutomationSchema,
  type CreateAutomationInput,
  TriggerSchema,
  type UpdateAutomationInput,
} from "@zibby/contracts";
import { EntityFileStore, searchByText } from "../shared/file-storage";
import { safeJson } from "../shared/file-storage/file-utils";
import {
  type MachineState,
  automationsStateFile,
  mutateMachineState,
  readMachineState,
} from "../shared/machine-state";

export const AUTOMATIONS_DIR = "AUTOMATIONS_DIR";
/**
 * DI token for this machine's state file (`<data>/automations-state.json`): `enabled`,
 * the `trigger` / `approval` overrides and `lastFiredAt`. The recipe holds definitions only.
 */
export const AUTOMATIONS_STATE_FILE = "AUTOMATIONS_STATE_FILE";

export class AutomationNotFoundError extends Error {
  constructor(public readonly id: string) {
    super(`Automation "${id}" not found`);
    this.name = "AutomationNotFoundError";
  }
}
export class AutomationConflictError extends Error {
  constructor(public readonly id: string) {
    super(`Automation "${id}" already exists`);
    this.name = "AutomationConflictError";
  }
}
export class InvalidAutomationIdError extends Error {
  constructor(public readonly id: string) {
    super(`Invalid automation id: "${id}"`);
    this.name = "InvalidAutomationIdError";
  }
}
/** A system automation is seeded by ZIBBY: it can't be deleted, and only its
 *  schedule (`trigger`) and `enabled` state may be edited. Both routes surface
 *  this as a 409. */
export class SystemAutomationError extends Error {
  constructor(public readonly id: string) {
    super(
      `Automation "${id}" is a system automation — it cannot be deleted, only rescheduled or toggled`,
    );
    this.name = "SystemAutomationError";
  }
}

/** Stable id of the nightly memory-distillation system automation. */
export const MEMORY_DISTILL_AUTOMATION_ID = "memory-distill";
/** Stable id of the nightly self-knowledge-refresh system automation (F4c). */
export const SELF_KNOWLEDGE_AUTOMATION_ID = "self-knowledge-refresh";
/** Stable id of the nightly vault-lint system automation. */
export const VAULT_LINT_AUTOMATION_ID = "vault-lint";
/** Stable ids of the nightly raw→wiki ingest and the monthly raw/ prune. */
export const VAULT_INGEST_AUTOMATION_ID = "vault-ingest";
export const VAULT_PRUNE_AUTOMATION_ID = "vault-prune";
/** Stable id of the evening Slack-digest system automation. */
export const SLACK_DIGEST_AUTOMATION_ID = "slack-digest";
/** Stable id of the weekly Security security-scan system automation (F5a). */
export const SECURITY_SCAN_AUTOMATION_ID = "security-scan";
/** Stable id of the nightly Arch quality-audit system automation (F5c). */
export const ARCH_AUDIT_AUTOMATION_ID = "arch-audit";
/**
 * System automations that were removed (the post-merge watch feature). A leftover
 * recipe file is ignored.
 */
export const RETIRED_SYSTEM_AUTOMATION_IDS = ["post-merge-watch", "signal-post-merge-red"] as const;
/** Stable id of the nightly PR-review-learning system automation (v1). */
export const REVIEW_LEARN_AUTOMATION_ID = "review-learn";
/** Stable id of the weekly external-skills update system automation. */
export const EXTERNAL_DEPS_UPDATE_AUTOMATION_ID = "external-deps-update";

/**
 * System automations ZIBBY owns. They exist without a recipe file and, like every
 * automation, are off until switched on for this machine. They embody capabilities that
 * are the *system's*, not an agent's or the operator's — so they can't be deleted,
 * only rescheduled. Memory distillation is the canonical one: agents stay
 * memory-blind, and learning-from-runs runs here as infrastructure. (Phase 116a:
 * `discovery`/`research-digest`/`app-ideas` were retired — the operator now
 * targets the `code-audit`/`research` workflows directly for that work instead.)
 */
export const SYSTEM_AUTOMATIONS: readonly Omit<Automation, "enabled">[] = [
  {
    id: "morning-briefing",
    name: "Ranní briefing",
    description:
      "Každé ráno sestaví briefing z aktivit, běhů a paměti a doručí ho do Tasků — co se stalo a co čeká na tebe.",
    trigger: { type: "cron", expr: "0 7 * * *" },
    target: { type: "briefing" },
    system: true,
  },
  {
    id: MEMORY_DISTILL_AUTOMATION_ID,
    name: "Destilace paměti",
    description:
      "Noční průchod dokončenými běhy — levný model z nich vydestiluje trvalé poznatky do vaultu.",
    trigger: { type: "cron", expr: "0 3 * * *" },
    target: { type: "memory-distill" },
    system: true,
  },
  {
    id: "nightly-patterns",
    name: "Extrakce vzorů",
    description:
      "Projde 30 dní schvalovacích rozhodnutí, najde opakované vzory a navrhne z nich pravidla do vaultu pro briefing.",
    trigger: { type: "cron", expr: "0 23 * * *" },
    target: { type: "pattern-extract" },
    system: true,
  },
  {
    id: "gap-detect",
    name: "Návrhy na automatizaci",
    description:
      "Sleduje opakovaně zadávané ruční tasky a navrhne, co by šlo automatizovat. Sám nic nevytváří.",
    trigger: { type: "cron", expr: "0 23 * * *" },
    target: { type: "gap-detect" },
    system: true,
  },
  {
    id: REVIEW_LEARN_AUTOMATION_ID,
    name: "Učení z review",
    description:
      "Stáhne review komentáře z PR, které ZIBBY otevřel, a poznámky operátora k přepracování z workflow runů a vydestiluje z nich kandidátní pravidla; při druhém výskytu je předloží ke schválení.",
    // 3:15 — after the 3:00 distill, before the 3:30 self-knowledge refresh.
    trigger: { type: "cron", expr: "15 3 * * *" },
    target: { type: "review-learn" },
    system: true,
  },
  {
    id: "agent-factory",
    name: "Továrna agentů",
    description:
      "Hledá opakované běhy přes orchestrator-fallback, kde chybí specialista, a navrhne nového agenta (čeká na schválení).",
    trigger: { type: "cron", expr: "0 4 * * 1" },
    target: { type: "agent-factory" },
    system: true,
  },
  {
    id: SELF_KNOWLEDGE_AUTOMATION_ID,
    name: "Obnova sebeznalosti",
    description:
      "Každou noc přegeneruje vault poznámku o sobě samém — agenty, workflow, pravidla gate a kanály.",
    // 3:30 — after the 3:00 distill, before the 7:00 briefing.
    trigger: { type: "cron", expr: "30 3 * * *" },
    target: { type: "self-knowledge" },
    system: true,
  },
  {
    id: VAULT_LINT_AUTOMATION_ID,
    name: "Lint vaultu",
    description:
      "Noční kontrola vaultu: rozbité odkazy, osiřelé a zastaralé poznámky, bujení tagů. Slack souhrny starší 30 dní zhustí na krátké shrnutí.",
    trigger: { type: "cron", expr: "30 3 * * *" },
    target: { type: "vault-lint" },
    system: true,
  },
  {
    id: VAULT_INGEST_AUTOMATION_ID,
    name: "Ingest do wiki",
    description:
      "Každou noc vydestiluje nové surové poznámky (Slack souhrny, distilled běhy, reporty, briefingy) do stránek wiki/topics a ke každé uchová odkazy na zdroje.",
    trigger: { type: "cron", expr: "0 4 * * *" },
    target: { type: "vault-ingest" },
    system: true,
  },
  {
    id: VAULT_PRUNE_AUTOMATION_ID,
    name: "Úklid mozku",
    description:
      "Měsíčně smaže staré surové poznámky (už zpracované do wiki); odkazy na původní zdroje zůstanou v source-ledger.",
    trigger: { type: "cron", expr: "30 4 1 * *" },
    target: { type: "vault-prune" },
    system: true,
  },
  {
    id: SLACK_DIGEST_AUTOMATION_ID,
    name: "Denní souhrn Slacku",
    description:
      "Každý večer přečte přes claude.ai Slack konektor Slack od posledního uloženého dne (max 7 dní zpět) a uloží souhrn každého dne do vaultu jako slack-<datum>.",
    trigger: { type: "cron", expr: "0 22 * * *" },
    target: { type: "slack-digest" },
    system: true,
  },
  {
    // NS2 F5a — Security's weekly security watch: fail-open no-op on a green system.
    id: SECURITY_SCAN_AUTOMATION_ID,
    name: "Bezpečnostní hlídka",
    description:
      "Týdně projde Dependabot alerty a hledá úniky secretů v repozitářích projektů; na kritickou CVE připraví opravu přes gate.",
    trigger: { type: "cron", expr: "0 5 * * 1" },
    target: { type: "security-scan" },
    system: true,
  },
  {
    // NS2 F5c — Arch's nightly quality audit: fail-open no-op on a green system.
    id: ARCH_AUDIT_AUTOMATION_ID,
    name: "Noční audit kvality",
    description:
      "Noční audit kódu ZIBBY: změny god-nodů a komunit v grafu a cyklické závislosti. Nálezy jdou do vaultu a briefingu.",
    trigger: { type: "cron", expr: "0 2 * * *" },
    target: { type: "arch-audit" },
    system: true,
  },
  {
    // Weekly pull of installed external (GitHub) skills. Network-only, read-only
    // upstream; an unreachable repo just records `lastError`.
    id: EXTERNAL_DEPS_UPDATE_AUTOMATION_ID,
    name: "Aktualizace externích závislostí",
    description:
      "Týdně zkontroluje nainstalované externí skills na GitHubu a změněné složky aktualizuje; každou aktualizaci zapíše do aktivity a briefingu.",
    trigger: { type: "cron", expr: "0 4 * * 1" },
    target: { type: "external-skills-sync" },
    system: true,
  },
  // Signal-triggered system automations (replace the retired handoff rules). Each hands
  // the emitting department's finding to Dev as a task; the signal's title+body is
  // appended to `text` at dispatch. `approval: "ask"` parks a Tier-3 approval first.
  {
    id: "signal-cve-critical",
    name: "Kritická CVE → Dev",
    description:
      "Když Security nahlásí kritickou CVE, předá ji Devu jako task na opravu ve vlastní větvi.",
    trigger: { type: "signal", kind: "cve", from: "sec", minSeverity: "critical" },
    target: {
      type: "task",
      text: "Prepare a fix for this critical vulnerability on its own branch. Do not push or merge — the PR is the gate.",
      target: { kind: "department", id: "dev", name: "dev" },
    },
    system: true,
  },
  {
    id: "signal-arch-audit",
    name: "Nálezy auditu architektury → Dev",
    description: "Předá nálezy auditu architektury Devu k opravě — až po tvém schválení.",
    trigger: { type: "signal", kind: "audit-batch", from: "qa" },
    target: {
      type: "task",
      text: "Review these architecture findings and prepare the worthwhile fixes on their own branch.",
      target: { kind: "department", id: "dev", name: "dev" },
    },
    approval: "ask",
    system: true,
  },
  {
    // TODO 13 — a QA-owned workflow's delivered findings (a file output, e.g.
    // qa-findings.md) → a Dev task. Parks a Tier-3 approval first.
    id: "signal-qa-findings",
    name: "Nálezy QA → Dev",
    description: "Předá nálezy QA Devu, aby je reprodukoval a opravil — až po tvém schválení.",
    trigger: { type: "signal", kind: "qa-findings", from: "qa" },
    target: {
      type: "task",
      text: "Review these QA findings, reproduce each one, and prepare fixes for the confirmed defects on their own branch. Do not push or merge — the PR is the gate.",
      target: { kind: "department", id: "dev", name: "dev" },
    },
    approval: "ask",
    system: true,
  },
  {
    id: "signal-research",
    name: "Výsledek výzkumu → Dev",
    description: "Předá dokončený výzkum z R&D Devu, aby na něm stavěl — až po tvém schválení.",
    trigger: { type: "signal", kind: "research-artifact", from: "rnd" },
    target: {
      type: "task",
      text: "Build on this delivered research.",
      target: { kind: "department", id: "dev", name: "dev" },
    },
    approval: "ask",
    system: true,
  },
];

const isRetired = (id: string): boolean =>
  (RETIRED_SYSTEM_AUTOMATION_IDS as readonly string[]).includes(id);

/** Durable, file-backed persistence for automations — one `<id>.json` each. */
@Injectable()
export class AutomationsStorageService extends EntityFileStore<Automation> {
  protected readonly fileExt = ".json";
  protected readonly idRegex = AGENT_ID_REGEX;

  private readonly stateFile: string;

  constructor(
    @Inject(AUTOMATIONS_DIR) dir: string,
    @Optional() @Inject(AUTOMATIONS_STATE_FILE) stateFile?: string,
  ) {
    super(dir);
    this.stateFile = path.resolve(stateFile ?? automationsStateFile());
  }

  /**
   * The automation as this machine runs it: the definition (code fields win over a
   * recipe file for a system id) with this machine's state on top. No state → off.
   */
  private effective(definition: Automation, state: MachineState): Automation {
    const entry = state[definition.id] ?? {};
    const trigger = TriggerSchema.safeParse(entry.trigger).data;
    const { approval, lastFiredAt } = entry;
    return {
      ...definition,
      enabled: entry.enabled === true,
      ...(trigger ? { trigger } : {}),
      ...(approval === "ask" || approval === "auto" ? { approval } : {}),
      ...(typeof lastFiredAt === "string" ? { lastFiredAt } : {}),
    };
  }

  /** A system automation: code owns name/description/target, a recipe may set the rest. */
  private systemDefinition(id: string, recipe?: Automation): Automation | undefined {
    const def = SYSTEM_AUTOMATIONS.find((a) => a.id === id);
    if (!def) return undefined;
    const { name, description, target } = def;
    return {
      ...(recipe ?? { ...def, enabled: false }),
      name,
      description,
      target,
      system: true,
    };
  }

  /** What the recipes (or code) say, before this machine's state. */
  private async definition(id: string): Promise<Automation> {
    this.resolveFile(id); // refuse unsafe ids
    if (isRetired(id)) throw new AutomationNotFoundError(id);
    const recipe = await super.get(id).catch((error: unknown) => {
      if (error instanceof AutomationNotFoundError) return undefined;
      throw error;
    });
    const found = this.systemDefinition(id, recipe) ?? recipe;
    if (!found) throw new AutomationNotFoundError(id);
    return found;
  }

  override async get(id: string): Promise<Automation> {
    return this.effective(await this.definition(id), await readMachineState(this.stateFile));
  }

  override async list(): Promise<Automation[]> {
    const [recipes, state] = await Promise.all([super.list(), readMachineState(this.stateFile)]);
    const byId = new Map(recipes.filter((a) => !isRetired(a.id)).map((a) => [a.id, a]));
    for (const { id } of SYSTEM_AUTOMATIONS) {
      const system = this.systemDefinition(id, byId.get(id));
      if (system) byId.set(id, system);
    }
    return [...byId.values()].map((a) => this.effective(a, state)).sort(this.compare);
  }

  /** Merge into one state entry; an `undefined` value removes that field. */
  private async patchState(id: string, values: Record<string, unknown>): Promise<void> {
    await mutateMachineState(this.stateFile, (state) => {
      const next = { ...state[id], ...values };
      for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
      state[id] = next;
      return true;
    });
  }

  async create(input: CreateAutomationInput): Promise<Automation> {
    const file = this.resolveFile(input.id);
    const taken = isRetired(input.id) || !!this.systemDefinition(input.id);
    if (taken || (await this.fileExists(file))) throw new AutomationConflictError(input.id);
    // `system` is server-owned — never settable through create.
    const automation: Automation = { ...input, system: false };
    await this.writeEntity(automation);
    // Replaces any leftover entry of an earlier automation with this id.
    await mutateMachineState(this.stateFile, (state) => {
      state[input.id] = { enabled: input.enabled };
      return true;
    });
    return automation;
  }

  /** `enabled`, `trigger` and `approval` go to the state; only the rest touches the recipe. */
  async update(id: string, patch: UpdateAutomationInput): Promise<Automation> {
    const base = await this.definition(id);
    const { enabled, trigger, approval, engine, engineModel, ...rest } = patch;
    // System automations allow only a reschedule or an enable/disable toggle —
    // any change to `target`/`name`/`prompt` etc. is refused.
    if (base.system) {
      const locked = [approval, engine, engineModel, ...Object.values(rest)];
      if (locked.some((value) => value !== undefined)) throw new SystemAutomationError(id);
    }
    const next: Automation = { ...base, ...rest };
    const description = next.description?.trim();
    if (description) next.description = description;
    else delete next.description;
    // `null` clears the engine override (and its model); a value sets it.
    if (engine === null) {
      delete next.engine;
      delete next.engineModel;
    } else if (engine) next.engine = engine;
    if (engineModel === null) delete next.engineModel;
    else if (engineModel) next.engineModel = engineModel;
    if (!base.system && this.serialize(next) !== this.serialize(base)) await this.writeEntity(next);

    const values: Record<string, unknown> = {};
    if (enabled !== undefined) values.enabled = enabled;
    // An override equal to the recipe default is dropped, so the default keeps applying.
    if (trigger !== undefined)
      values.trigger = isDeepStrictEqual(trigger, base.trigger) ? undefined : trigger;
    if (approval !== undefined) values.approval = approval === base.approval ? undefined : approval;
    if (Object.keys(values).length > 0) await this.patchState(id, values);
    return this.get(id);
  }

  /** Refuse to delete a system automation (it is rescheduling-only). */
  override async delete(id: string): Promise<void> {
    const existing = await this.definition(id);
    if (existing.system) throw new SystemAutomationError(id);
    await super.delete(id);
    await mutateMachineState(this.stateFile, (state) => (id in state ? delete state[id] : false));
  }

  /** Free-text search over automations by id and name. */
  async search(query: string): Promise<Automation[]> {
    return searchByText(await this.list(), query, (a) => [a.id, a.name]);
  }

  /** Stamp the last-fired time (idempotence + display) in the data root; the recipe file is untouched. */
  async markFired(id: string, at: string): Promise<Automation> {
    const existing = await this.get(id);
    await this.patchState(id, { lastFiredAt: at });
    return { ...existing, lastFiredAt: at };
  }

  protected idOf(automation: Automation): string {
    return automation.id;
  }

  protected serialize(automation: Automation): string {
    // `enabled` and `lastFiredAt` are this machine's state, never written to the recipe.
    const recipe: Partial<Automation> = { ...automation };
    delete recipe.enabled;
    delete recipe.lastFiredAt;
    return JSON.stringify(recipe);
  }

  /** A recipe's `enabled` / `lastFiredAt` (older files carry them) are never trusted. */
  protected tryParse(raw: string): Automation | null {
    const json = safeJson(raw);
    if (!json || typeof json !== "object") return null;
    const recipe: Record<string, unknown> = { ...json, enabled: false };
    delete recipe.lastFiredAt;
    return AutomationSchema.safeParse(recipe).data ?? null;
  }

  protected compare(a: Automation, b: Automation): number {
    return a.id.localeCompare(b.id);
  }

  protected notFound(id: string): Error {
    return new AutomationNotFoundError(id);
  }

  protected invalidId(id: string): Error {
    return new InvalidAutomationIdError(id);
  }
}
