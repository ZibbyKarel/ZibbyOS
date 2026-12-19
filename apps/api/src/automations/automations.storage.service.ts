import { promises as fs } from "node:fs";
import * as path from "node:path";

import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  AGENT_ID_REGEX,
  type Automation,
  AutomationSchema,
  type CreateAutomationInput,
  type UpdateAutomationInput,
} from "@zibby/contracts";
import { dataDir } from "../shared/data-dir";
import { EntityFileStore, searchByText, withPathLock } from "../shared/file-storage";
import { ensureDir, safeJson, writeFileAtomic } from "../shared/file-storage/file-utils";

export const AUTOMATIONS_DIR = "AUTOMATIONS_DIR";
/** DI token for the runtime-state file (`<data>/automations-state.json`). */
export const AUTOMATIONS_STATE_FILE = "AUTOMATIONS_STATE_FILE";

/** Runtime state per automation id — kept out of the recipes git checkout. */
type AutomationState = Record<string, { lastFiredAt: string }>;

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
 * Seeded system automations that were removed (the post-merge watch feature).
 * Their files are deleted on boot so a stale target/trigger never fails to parse.
 */
export const RETIRED_SYSTEM_AUTOMATION_IDS = ["post-merge-watch", "signal-post-merge-red"] as const;
/** Stable id of the nightly PR-review-learning system automation (v1). */
export const REVIEW_LEARN_AUTOMATION_ID = "review-learn";
/** Stable id of the weekly external-skills update system automation. */
export const EXTERNAL_DEPS_UPDATE_AUTOMATION_ID = "external-deps-update";

/**
 * System automations ZIBBY owns and seeds on boot. They embody capabilities that
 * are the *system's*, not an agent's or the operator's — so they can't be deleted,
 * only rescheduled. Memory distillation is the canonical one: agents stay
 * memory-blind, and learning-from-runs runs here as infrastructure. (Phase 116a:
 * `discovery`/`research-digest`/`app-ideas` were retired — the operator now
 * targets the `code-audit`/`research` workflows directly for that work instead.)
 */
export const SYSTEM_AUTOMATIONS: readonly Automation[] = [
  {
    id: "morning-briefing",
    name: "Ranní briefing",
    description:
      "Každé ráno sestaví briefing z aktivit, běhů a paměti a doručí ho do Tasků — co se stalo a co čeká na tebe.",
    trigger: { type: "cron", expr: "0 7 * * *" },
    target: { type: "briefing" },
    enabled: true,
    system: true,
  },
  {
    id: MEMORY_DISTILL_AUTOMATION_ID,
    name: "Destilace paměti",
    description:
      "Noční průchod dokončenými běhy — levný model z nich vydestiluje trvalé poznatky do vaultu.",
    trigger: { type: "cron", expr: "0 3 * * *" },
    target: { type: "memory-distill" },
    enabled: true,
    system: true,
  },
  {
    id: "nightly-patterns",
    name: "Extrakce vzorů",
    description:
      "Projde 30 dní schvalovacích rozhodnutí, najde opakované vzory a navrhne z nich pravidla do vaultu pro briefing.",
    trigger: { type: "cron", expr: "0 23 * * *" },
    target: { type: "pattern-extract" },
    enabled: true,
    system: true,
  },
  {
    id: "gap-detect",
    name: "Návrhy na automatizaci",
    description:
      "Sleduje opakovaně zadávané ruční tasky a navrhne, co by šlo automatizovat. Sám nic nevytváří.",
    trigger: { type: "cron", expr: "0 23 * * *" },
    target: { type: "gap-detect" },
    // On: deterministic, no model call, creates nothing — it only feeds the Návrhy widget.
    enabled: true,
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
    // Off by default: it costs GitHub calls and a model pass per project, so the
    // operator turns it on per engagement (the gap-detect/agent-factory posture).
    enabled: false,
    system: true,
  },
  {
    id: "agent-factory",
    name: "Továrna agentů",
    description:
      "Hledá opakované běhy přes orchestrator-fallback, kde chybí specialista, a navrhne nového agenta (čeká na schválení).",
    trigger: { type: "cron", expr: "0 4 * * 1" },
    target: { type: "agent-factory" },
    enabled: false,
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
    enabled: true,
    system: true,
  },
  {
    id: VAULT_LINT_AUTOMATION_ID,
    name: "Lint vaultu",
    description:
      "Noční kontrola vaultu: rozbité odkazy, osiřelé a zastaralé poznámky, bujení tagů. Slack souhrny starší 30 dní zhustí na krátké shrnutí.",
    trigger: { type: "cron", expr: "30 3 * * *" },
    target: { type: "vault-lint" },
    enabled: true,
    system: true,
  },
  {
    id: VAULT_INGEST_AUTOMATION_ID,
    name: "Ingest do wiki",
    description:
      "Každou noc vydestiluje nové surové poznámky (Slack souhrny, distilled běhy, reporty, briefingy) do stránek wiki/topics a ke každé uchová odkazy na zdroje.",
    trigger: { type: "cron", expr: "0 4 * * *" },
    target: { type: "vault-ingest" },
    enabled: true,
    system: true,
  },
  {
    id: VAULT_PRUNE_AUTOMATION_ID,
    name: "Úklid mozku",
    description:
      "Měsíčně smaže staré surové poznámky (už zpracované do wiki); odkazy na původní zdroje zůstanou v source-ledger.",
    trigger: { type: "cron", expr: "30 4 1 * *" },
    target: { type: "vault-prune" },
    enabled: true,
    system: true,
  },
  {
    id: SLACK_DIGEST_AUTOMATION_ID,
    name: "Denní souhrn Slacku",
    description:
      "Každý večer přečte přes claude.ai Slack konektor Slack od posledního uloženého dne (max 7 dní zpět) a uloží souhrn každého dne do vaultu jako slack-<datum>.",
    trigger: { type: "cron", expr: "0 22 * * *" },
    target: { type: "slack-digest" },
    enabled: true,
    system: true,
  },
  {
    // NS2 F5a — Security's weekly security watch. Seeded `enabled: true` (charter
    // duty 6, orchestrator addendum ruling #3): fail-open no-op on a green system,
    // so waking it by default makes the chair real without risk.
    id: SECURITY_SCAN_AUTOMATION_ID,
    name: "Bezpečnostní hlídka",
    description:
      "Týdně projde Dependabot alerty a hledá úniky secretů v repozitářích projektů; na kritickou CVE připraví opravu přes gate.",
    trigger: { type: "cron", expr: "0 5 * * 1" },
    target: { type: "security-scan" },
    enabled: true,
    system: true,
  },
  {
    // NS2 F5c — Arch's nightly quality audit. Seeded `enabled: true` (same
    // reasoning as Security above): fail-open no-op on a green system.
    id: ARCH_AUDIT_AUTOMATION_ID,
    name: "Noční audit kvality",
    description:
      "Noční audit kódu ZIBBY: změny god-nodů a komunit v grafu a cyklické závislosti. Nálezy jdou do vaultu a briefingu.",
    trigger: { type: "cron", expr: "0 2 * * *" },
    target: { type: "arch-audit" },
    enabled: true,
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
    enabled: true,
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
    enabled: true,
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
    enabled: true,
    system: true,
  },
  {
    // TODO 13 — a QA-owned workflow's delivered findings (e.g. web-qa's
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
    enabled: true,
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
    enabled: true,
    system: true,
  },
];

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
    this.stateFile = path.resolve(
      stateFile ?? process.env.AUTOMATIONS_STATE_FILE ?? dataDir("automations-state.json"),
    );
  }

  /** Tolerant read: missing or corrupt → empty. */
  private async readState(): Promise<AutomationState> {
    const raw = await fs.readFile(this.stateFile, "utf8").catch(() => null);
    const parsed = raw === null ? null : safeJson(raw);
    const out: AutomationState = {};
    if (parsed && typeof parsed === "object") {
      for (const [id, entry] of Object.entries(parsed)) {
        const at =
          entry && typeof entry === "object"
            ? (entry as { lastFiredAt?: unknown }).lastFiredAt
            : null;
        if (typeof at === "string") out[id] = { lastFiredAt: at };
      }
    }
    return out;
  }

  private async mutateState(fn: (state: AutomationState) => boolean): Promise<void> {
    await withPathLock(this.stateFile, async () => {
      const state = await this.readState();
      if (!fn(state)) return;
      await ensureDir(path.dirname(this.stateFile));
      await writeFileAtomic(this.stateFile, JSON.stringify(state));
    });
  }

  private overlay(automation: Automation, state: AutomationState): Automation {
    const at = state[automation.id]?.lastFiredAt;
    return at ? { ...automation, lastFiredAt: at } : automation;
  }

  override async get(id: string): Promise<Automation> {
    return this.overlay(await super.get(id), await this.readState());
  }

  override async list(): Promise<Automation[]> {
    const [all, state] = await Promise.all([super.list(), this.readState()]);
    return all.map((a) => this.overlay(a, state));
  }

  async onModuleInit(): Promise<void> {
    await super.onModuleInit();
    // Legacy recipe files carry `lastFiredAt`: move it into the state once.
    const legacy = (await super.list()).filter((a) => a.lastFiredAt);
    await this.mutateState((state) => {
      let changed = false;
      for (const a of legacy) {
        if (a.lastFiredAt && !state[a.id]) {
          state[a.id] = { lastFiredAt: a.lastFiredAt };
          changed = true;
        }
      }
      return changed;
    });
    await this.retireSystem();
    await this.seedSystem();
  }

  /** Remove the seeded files of retired system automations (idempotent). */
  private async retireSystem(): Promise<void> {
    for (const id of RETIRED_SYSTEM_AUTOMATION_IDS) {
      await fs.rm(this.resolveFile(id), { force: true });
    }
  }

  /**
   * Ensure every system automation exists, self-healing on each boot: create the
   * ones missing, and re-assert the server-owned fields (`system`, `target`, `name`, `description`)
   * on the ones present — while preserving the operator's `trigger` and `enabled` from
   * disk. `lastFiredAt` lives in the state file; the heal never writes it.
   */
  private async seedSystem(): Promise<void> {
    for (const def of SYSTEM_AUTOMATIONS) {
      let existing: Automation | null = null;
      try {
        existing = await this.get(def.id);
      } catch (error) {
        if (!(error instanceof AutomationNotFoundError)) throw error;
      }
      if (!existing) {
        await this.writeEntity({ ...def });
        continue;
      }
      const healed: Automation = {
        ...existing,
        name: def.name,
        description: def.description,
        target: def.target,
        system: true,
      };
      if (this.serialize(existing) !== this.serialize(healed)) await this.writeEntity(healed);
    }
  }

  async create(input: CreateAutomationInput): Promise<Automation> {
    const file = this.resolveFile(input.id);
    if (await this.fileExists(file)) throw new AutomationConflictError(input.id);
    // `system` is server-owned — never settable through create.
    const automation: Automation = { ...input, system: false };
    await this.writeEntity(automation);
    return automation;
  }

  async update(id: string, patch: UpdateAutomationInput): Promise<Automation> {
    return this.updateEntity(id, (existing) => {
      // System automations allow only a reschedule or an enable/disable toggle —
      // any change to `target`/`name`/`prompt` etc. is refused.
      if (existing.system) {
        const touchesLockedField = Object.entries(patch).some(
          ([key, value]) => key !== "trigger" && key !== "enabled" && value !== undefined,
        );
        if (touchesLockedField) throw new SystemAutomationError(id);
      }
      const { engine, engineModel, ...rest } = patch;
      const next: Automation = { ...existing, ...rest, id: existing.id, system: existing.system };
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
      return next;
    });
  }

  /** Refuse to delete a system automation (it is rescheduling-only). */
  override async delete(id: string): Promise<void> {
    const existing = await this.get(id);
    if (existing.system) throw new SystemAutomationError(id);
    await super.delete(id);
    await this.mutateState((state) => (id in state ? delete state[id] : false));
  }

  /** Free-text search over automations by id and name. */
  async search(query: string): Promise<Automation[]> {
    return searchByText(await this.list(), query, (a) => [a.id, a.name]);
  }

  /** Stamp the last-fired time (idempotence + display) in the data root; the recipe file is untouched. */
  async markFired(id: string, at: string): Promise<Automation> {
    const existing = await this.get(id);
    await this.mutateState((state) => {
      state[id] = { lastFiredAt: at };
      return true;
    });
    return { ...existing, lastFiredAt: at };
  }

  protected idOf(automation: Automation): string {
    return automation.id;
  }

  protected serialize(automation: Automation): string {
    // `lastFiredAt` is runtime state (see AUTOMATIONS_STATE_FILE), never written to the recipe.
    const recipe: Automation = { ...automation };
    delete recipe.lastFiredAt;
    return JSON.stringify(recipe);
  }

  protected tryParse(raw: string): Automation | null {
    return this.parseJson(AutomationSchema, raw);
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
