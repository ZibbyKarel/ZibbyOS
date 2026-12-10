import { Injectable } from "@nestjs/common";
import type {
  Briefing,
  CreateTaskResult,
  DepartmentId,
  DepartmentState,
  DepartmentWithStatus,
  KnowledgeBaseSource,
  TaskTarget,
} from "@zibby/contracts";
import { NoteIdSchema } from "@zibby/contracts";
import { ActivityLogService } from "../activity/activity-log.service";
import { BriefingService } from "../briefing/briefing.service";
import { MachineActionRejectedError, MachineService } from "../machine/machine.service";
import { KbReaderService } from "../kb/kb-reader.service";
import { KbRegistryService } from "../memory/kb-registry.service";
import { recallMemory as recallMemoryFromVault } from "../memory/recall.helper";
import { envelopeInbound } from "../shared/text/untrusted-envelope";
import { DuplicateNoteError, VaultService } from "../memory/vault.service";
import { DepartmentsService } from "../departments/departments.service";
import { TaskSchedulerService } from "../tasks/task-scheduler.service";
import type { ChatCreateTaskMeta } from "./chat-tool-result.registry";

/** `createTask`'s return: the Czech confirmation the model sees, plus the structured
 * data (when a run was actually dispatched) the MCP controller queues into the
 * {@link ChatCreateTaskMeta} registry for `chat-session.service#describeTool`. */
export interface ChatCreateTaskOutcome {
  text: string;
  meta?: ChatCreateTaskMeta;
}

/** Cap on how many "needs you" / "watching" lines the status summary lists. */
const MAX_STATUS_LINES = 5;

/** Max hits `search_knowledge_base` returns. */
const KB_SEARCH_LIMIT = 8;

/** F8 — how many `-N` suffixes {@link ChatToolsService.capturePersonalNote} tries
 * before giving up on an id collision. */
const MAX_CAPTURE_ID_ATTEMPTS = 5;

/**
 * F8 — a deterministic personal-note id: a slug of `title` when it yields
 * usable characters, else a timestamp (`personal-YYYYMMDD-HHmmss`). Always
 * re-validated against {@link NoteIdSchema} so a pathological title (all
 * punctuation, empty) can never produce an invalid write-path id. Pure —
 * exported for tests.
 */
export function personalNoteId(title: string | undefined, now: Date = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const timestampId = `personal-${stamp}`;
  if (!title) return timestampId;
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  if (!slug) return timestampId;
  const candidate = `personal-${slug}`;
  return NoteIdSchema.safeParse(candidate).success ? candidate : timestampId;
}

/** Cap on how many recent owner-tagged activity lines the per-department status lists. */
const MAX_DEPARTMENT_ACTIVITY_LINES = 3;

/** NS2 F3c — the Czech state phrase for a per-department status answer. */
const DEPARTMENT_STATE_LABEL: Record<DepartmentState, string> = {
  idle: "v klidu",
  running: "právě pracuje",
  report: "má nové reporty",
  waiting: "čeká na tvé rozhodnutí",
  error: "má chybu",
};

/**
 * The action surface the chat-first assistant reaches through MCP tool-use: it can
 * DISPATCH work ({@link createTask}), RECALL memory ({@link recallMemory}) and REPORT
 * status ({@link getStatus}). Pure delegation to the existing domain services — kept
 * apart from the SDK/transport wiring (the MCP controller registers the tools and
 * calls these) so the tool LOGIC is unit-testable with mocked services, no model and
 * no transport in the loop.
 */
@Injectable()
export class ChatToolsService {
  constructor(
    private readonly scheduler: TaskSchedulerService,
    private readonly vault: VaultService,
    private readonly briefing: BriefingService,
    private readonly machine: MachineService,
    // NS2 F3c — the per-department `get_status` lens (DepartmentsModule import;
    // ActivityLogService comes from the @Global activity module).
    private readonly departments: DepartmentsService,
    private readonly activity: ActivityLogService,
    // Mozek KB tools (operator chat is unscoped, like recall_memory).
    private readonly kbRegistry: KbRegistryService,
    private readonly kbReader: KbReaderService,
  ) {}

  /**
   * Dispatch a new work task the operator explicitly asked for (build/fix/run …).
   * Routes through the normal scheduler, so it hits the approval gate exactly like the
   * New Task dialog. Returns a short confirmation naming the chosen target / run, plus
   * (when a run was actually dispatched) the structured `meta` the MCP controller
   * queues for `chat-session.service#describeTool` to enrich the tool event with.
   *
   * `explicitTarget` (Fáze 14.2, the @mention picker) is passed straight through to
   * the scheduler — "explicit target overrides the classifier" — and, when used, gets
   * a short note appended to the confirmation so the model knows routing was explicit.
   */
  async createTask(input: {
    text: string;
    paths?: string[];
    explicitTarget?: TaskTarget;
    /** D-020 — forwarded straight to the scheduler so the dispatched run gets the
     *  turn's attached files through the existing run-attachments path. */
    attachmentSetId?: string;
  }): Promise<ChatCreateTaskOutcome> {
    const result: CreateTaskResult = await this.scheduler.createTask(
      {
        text: input.text,
        source: "chat",
        ...(input.paths && input.paths.length > 0 ? { paths: input.paths } : {}),
        ...(input.attachmentSetId ? { attachmentSetId: input.attachmentSetId } : {}),
      },
      undefined,
      undefined,
      input.explicitTarget,
    );
    if (result.outcome === "scheduled") {
      return {
        text: `Naplánoval jsem úkol (${result.task.id}) na ${new Date(
          result.task.scheduledAt,
        ).toISOString()}.`,
      };
    }
    // The chat tool calls the scheduler synchronously (no `background`), so it always
    // gets `dispatched`/`scheduled` — never the dialog's `pending`. Guard it anyway so
    // the union stays exhaustive.
    if (result.outcome === "pending") {
      return { text: `Spustil jsem úkol (${result.task.id}) — připravuje se na pozadí.` };
    }
    const target = describeTarget(result.target);
    const explicitNote = input.explicitTarget
      ? ` Oslovil jsi přímo ${target}, klasifikátor jsem tedy přeskočil.`
      : "";
    return {
      text: `Spustil jsem úkol (${result.task.id}) — ${target}. Běh: ${result.runRef}.${explicitNote}`,
      meta: { runRef: result.runRef, taskId: result.task.id, target: result.target },
    };
  }

  /** Search the Obsidian vault and return the top few hits compactly (title + snippet). */
  async recallMemory(query: string): Promise<string> {
    return recallMemoryFromVault(this.vault, query);
  }

  /** The mozek's connected knowledge bases (registry), one line each. */
  async listKnowledgeBases(): Promise<string> {
    const kbs = await this.kbRegistry.list();
    if (kbs.length === 0) return "No knowledge base is connected in the mozek.";
    return kbs
      .map((k) => `- ${k.id} — ${k.name} [${k.domain}] ${k.description} (root: ${k.root})`)
      .join("\n");
  }

  /** Search one registry KB; hits are KB-authored, so they ride the untrusted envelope (Law 4). */
  async searchKnowledgeBase(kbId: string, query: string): Promise<string> {
    const source = await this.kbSource(kbId);
    if (typeof source === "string") return source;
    const hits = await this.kbReader.search(source, query, KB_SEARCH_LIMIT);
    if (hits.length === 0) return `No results for "${query}" in knowledge base ${kbId}.`;
    return hits
      .map((h) => `- [${kbId}]\n${envelopeInbound(`${h.path} — ${h.title}\n${h.snippet}`)}`)
      .join("\n\n");
  }

  /** Read one note of a registry KB (path as cited by search, or a bare note id). */
  async readKnowledgeBaseNote(kbId: string, notePath: string): Promise<string> {
    const source = await this.kbSource(kbId);
    if (typeof source === "string") return source;
    const note = await this.kbReader.read(source, notePath);
    if (!note) return `No note "${notePath}" found in knowledge base ${kbId}.`;
    return `[${kbId}]\n${envelopeInbound(`${note.path} — ${note.title}\n\n${note.body}`)}`;
  }

  /** The reader source for a registry entry, or an error string for an unknown id. */
  private async kbSource(kbId: string): Promise<KnowledgeBaseSource | string> {
    const entry = await this.kbRegistry.get(kbId);
    if (!entry) {
      return `Unknown knowledge base "${kbId}". Call list_knowledge_bases for the available ids.`;
    }
    return {
      kind: "vault",
      path: entry.path,
      readOnly: true,
      root: entry.root,
      context: entry.context,
    };
  }

  /**
   * Summarize what's happening right now — pending decisions + what ZIBBY is
   * watching. NS2 F3c: with a `department` argument ("co dělá Dev?") the answer
   * narrows to that one department — its live state, tier counts, and the most
   * recent owner-tagged activity lines; without one, the global briefing summary
   * is unchanged.
   */
  async getStatus(department?: DepartmentId): Promise<string> {
    if (department) return this.departmentStatus(department);
    const briefing: Briefing = await this.briefing.assemble();
    return summarizeBriefing(briefing);
  }

  /** The per-department Czech status answer: state + counts + recent owned activity. */
  private async departmentStatus(id: DepartmentId): Promise<string> {
    // D-022: the id is a free string from the tool call — check it against the store.
    const found = await this.departments.get(id).catch(() => null);
    if (!found) return `Oddělení „${id}“ neexistuje.`;
    const row: DepartmentWithStatus = found;
    const parts: string[] = [`${row.name} — ${DEPARTMENT_STATE_LABEL[row.state]}.`];
    if (row.tier3Count > 0) {
      parts.push(`Čeká na tebe: ${row.tier3Count} (rozhodnutí ve frontě schválení).`);
    }
    if (row.tier2Count > 0) {
      parts.push(`K reportu od tvé poslední návštěvy: ${row.tier2Count}.`);
    }
    if (row.tier3Count === 0 && row.tier2Count === 0) {
      parts.push("Nic z něj teď nečeká na tvou pozornost.");
    }
    // Recent owner-tagged activity (F2c's `refs.department`), best-effort —
    // a failed read degrades to no activity lines, never a failed answer.
    const recent = await this.activity.list({ limit: 50 }).catch(() => []);
    const owned = recent
      .filter((e) => e.refs.department === id)
      .slice(0, MAX_DEPARTMENT_ACTIVITY_LINES);
    if (owned.length > 0) {
      parts.push("Poslední aktivita:", ...owned.map((e) => `- ${e.summary}`));
    }
    return parts.join("\n");
  }

  /**
   * F8 — quick capture: file a PRIVATE personal note to the operator's second
   * brain. Calls `VaultService.createNote` with NO `tier` — the zero-friction
   * "halda" path (defaults to `knowledge`, forces `raw: true`), so the
   * existing nightly distiller triages it like any other capture (FC-5, zero
   * distiller changes). ALWAYS stamps `frontmatter.domain: "personal"`
   * (domain-isolation invariant (c) — never conditional, never skippable). A
   * duplicate id retries with a `-N` suffix; any other vault failure — or
   * exhausting the retry budget — degrades to an apologetic string, never
   * throws into the MCP transport (fail-open, matching every other propose*
   * tool here).
   */
  async capturePersonalNote(input: { text: string; title?: string }): Promise<string> {
    const baseId = personalNoteId(input.title);
    for (let attempt = 0; attempt < MAX_CAPTURE_ID_ATTEMPTS; attempt++) {
      const id = attempt === 0 ? baseId : `${baseId}-${attempt + 1}`;
      try {
        const note = await this.vault.createNote({
          id,
          title: input.title ?? "Osobní poznámka",
          body: input.text,
          frontmatter: { domain: "personal" },
        });
        return `Zapsal jsem osobní poznámku (${note.id}) — v noci ji zařadím.`;
      } catch (err) {
        if (err instanceof DuplicateNoteError) continue;
        return "Omlouvám se, poznámku se mi nepodařilo zapsat.";
      }
    }
    return "Omlouvám se, poznámku se mi nepodařilo zapsat.";
  }

  /**
   * N5b: park a rename-files machine action behind the gate. Safe to expose to
   * chat — propose NEVER executes; the operator's approve in the queue does. A
   * refused guard (bad folder, collision, …) comes back as the message, not a crash.
   */
  async proposeRename(input: { folder: string; find: string; replace: string }): Promise<string> {
    try {
      const record = await this.machine.propose({ kind: "rename-files", ...input });
      return (
        `Připravil jsem přejmenování ${record.preview.length} souborů v ${input.folder} ` +
        `(„${input.find}" → „${input.replace}") — čeká na tvé schválení ve frontě.`
      );
    } catch (err) {
      if (err instanceof MachineActionRejectedError) return `Návrh jsem odmítl: ${err.message}`;
      throw err;
    }
  }

  /** N5b: park an open-Maps lookup behind the gate (opens a window only — still gated). */
  async proposeOpenMaps(query: string): Promise<string> {
    try {
      await this.machine.propose({ kind: "open-maps", query });
      return `Připravil jsem otevření Map s hledáním „${query}" — čeká na tvé schválení ve frontě.`;
    } catch (err) {
      if (err instanceof MachineActionRejectedError) return `Návrh jsem odmítl: ${err.message}`;
      throw err;
    }
  }

  /**
   * N5c: park opening a folder in the operator's file manager behind the gate
   * (opens a window only — still gated, still fail-closed on a bad path).
   */
  async proposeOpenFolder(path: string): Promise<string> {
    try {
      await this.machine.propose({ kind: "open-folder", path });
      return `Připravil jsem otevření složky ${path} — čeká na tvé schválení ve frontě.`;
    } catch (err) {
      if (err instanceof MachineActionRejectedError) return `Návrh jsem odmítl: ${err.message}`;
      throw err;
    }
  }
}

/**
 * A one-line, human-readable name for a dispatched task's chosen target. Exported
 * so `chat-session.service` can reuse the same wording — for the tool event's
 * summary (`target` known) and for the explicit-target line added to the turn's
 * system prompt.
 */
export function describeTarget(target: TaskTarget): string {
  switch (target.kind) {
    case "agent":
      return `agent ${target.name}`;
    case "workflow":
      return `workflow ${target.name}`;
    case "loop":
      return `cíl ${target.name}`;
    case "department":
      return `oddělení ${target.name}`;
    case "orchestrator":
      return "orchestrátor";
  }
}

/** Render a {@link Briefing} into a compact status report for the chat. */
function summarizeBriefing(b: Briefing): string {
  const parts: string[] = [b.headline];
  if (b.needsYou.length > 0) {
    parts.push(
      `Potřebuje tě (${b.needsYou.length}):`,
      ...b.needsYou.slice(0, MAX_STATUS_LINES).map((n) => `- ${n.summary}`),
    );
  }
  if (b.watching.length > 0) {
    const lines = b.watching
      .slice(0, MAX_STATUS_LINES)
      .map(
        (w) => `- ${w.summary ?? `kanál ${w.integrationId ?? "?"} (${w.newItems ?? 0} nových)`}`,
      );
    parts.push(`Sleduji (${b.watching.length}):`, ...lines);
  }
  if (b.needsYou.length === 0 && b.watching.length === 0) {
    parts.push("Nic teď nepotřebuje tvou pozornost.");
  }
  return parts.join("\n");
}
