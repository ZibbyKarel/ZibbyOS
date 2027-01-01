import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleInit } from "@nestjs/common";
import { ActivityLogService } from "../../activity/activity-log.service";
import { ApprovalsService, type ResumableRunner } from "../../approvals/approvals.service";
import { withPathLock } from "../../shared/file-storage";
import { isPrimaryInstance } from "../../shared/instance-role";
import { type SelfApiProposal, SelfApiProposalStore } from "./self-api-proposal.store";
import { type SelfApiOperation, buildSelfApiCatalog } from "./self-api.catalog";
import {
  SELF_API_CLIENT,
  type SelfApiClient,
  isPlainObject,
  probe,
  readCurrent,
} from "./self-api.current";
import { findReferrers } from "./self-api.referrers";

export const SELF_API_ENTITY_DIRS = Symbol("SELF_API_ENTITY_DIRS");

/** Where the entities that live in their own files are, for the copy taken before a delete. */
export interface SelfApiEntityDirs {
  agents: string;
  workflows: string;
  skills: string;
  goals: string;
}

/**
 * Everything a delete removes from disk, relative to the entity's dir. An `optional` source may
 * be absent; any other that cannot be copied stops the delete.
 */
const ENTITY_FILES: Record<
  keyof SelfApiEntityDirs,
  (id: string) => ReadonlyArray<{ path: string; optional?: true }>
> = {
  agents: (id) => [{ path: `${id}.md` }],
  workflows: (id) => [{ path: `${id}.workflow.md` }],
  skills: (id) => [{ path: id }],
  // `state/<id>/` holds state.json, timeline.jsonl and director/.
  goals: (id) => [{ path: `${id}.goal.md` }, { path: path.join("state", id), optional: true }],
};

/** The change is refused before anything is stored or written; the message is for the model. */
export class SelfApiRefusal extends Error {}

export interface SelfApiChange {
  params: Record<string, string>;
  body: Record<string, unknown>;
}

const DETAIL_BEFORE_MAX = 8000;
/** Body keys whose change is shown as high risk: shell commands, checkpoints, spend caps. */
const HIGH_RISK_KEYS = ["phases", "outputs", "budget"];

/** A copy fit for a human: inlined images are named, not dumped. */
function readable(value: unknown): unknown {
  if (typeof value === "string") {
    return value.startsWith("data:") ? `(obrázek, ${value.length} znaků)` : value;
  }
  if (Array.isArray(value)) return value.map(readable);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, readable(v)]));
}

function printed(value: unknown, max?: number): string {
  const clean = readable(value);
  const text = typeof clean === "string" ? clean : (JSON.stringify(clean, null, 2) ?? "(nic)");
  if (max === undefined || text.length <= max) return text;
  return `${text.slice(0, max)}\n… (zkráceno, celkem ${text.length} znaků)`;
}

export function referrersText(referrers: readonly string[]): string {
  if (referrers.length === 0) return "Nic na to neodkazuje.";
  return `Odkazuje na to:\n${referrers.map((line) => `- ${line}`).join("\n")}`;
}

/**
 * The approval's text. What would be written is shown in full (the operator approves exactly
 * that); only the replaced or deleted side is cut.
 */
function describeProposal(op: SelfApiOperation, record: SelfApiProposal): string {
  const lines = [`${op.summary} (${op.name} ${JSON.stringify(record.params)})`];
  if (record.kind === "delete") {
    if (op.router === "goals") {
      lines.push("", "Smaže se i stav cíle, jeho časová osa a data directora.");
    }
    lines.push("", referrersText(record.referrers), "");
    for (const [key, value] of Object.entries(record.before)) {
      lines.push(`--- ${key}`, printed(value, DETAIL_BEFORE_MAX));
    }
  }
  for (const [key, value] of Object.entries(record.body)) {
    if (record.kind === "update") {
      lines.push("", `--- ${key} (před)`, printed(record.before[key], DETAIL_BEFORE_MAX));
    }
    lines.push(`+++ ${key} (po)`, printed(value));
  }
  return lines.join("\n");
}

function risk(record: SelfApiProposal): "high" | "medium" {
  if (record.kind === "delete") return "high";
  return HIGH_RISK_KEYS.some((key) => key in record.body) ? "high" : "medium";
}

/** An automation's `lastFiredAt` is run state: it firing is not a change of the automation. */
function definition(entity: Record<string, unknown>): Record<string, unknown> {
  const out = { ...entity };
  delete out.lastFiredAt;
  return out;
}

/**
 * Deletes that would remove more than the entity's own files, or that the controller refuses
 * anyway: refused up front.
 */
function assertDeletable(op: SelfApiOperation, entity: Record<string, unknown>): void {
  if (op.router === "teams" && entity.knowledgeBase !== undefined) {
    throw new SelfApiRefusal(
      "Tým má znalostní bázi a smazání by upravilo i registr v mozku — smaž ho v UI.",
    );
  }
  if (op.router === "automations" && entity.system === true) {
    throw new SelfApiRefusal("Systémovou automatizaci nelze smazat.");
  }
  if (op.router === "skills" && entity.source !== undefined) {
    throw new SelfApiRefusal("Externí skill nelze smazat — odinstaluj ho v UI.");
  }
}

/**
 * The chat's gated writes: a change from a non-interactive turn is stored here, parked as one
 * `self-api-edit` approval and applied only when approved. Every delete, the interactive one
 * too, first leaves the entity's snapshot in the record; without it nothing is deleted.
 */
@Injectable()
export class SelfApiProposalService
  implements OnModuleInit, OnApplicationBootstrap, ResumableRunner
{
  constructor(
    private readonly store: SelfApiProposalStore,
    private readonly approvals: ApprovalsService,
    private readonly activity: ActivityLogService,
    @Inject(SELF_API_CLIENT) private readonly client: SelfApiClient,
    @Inject(SELF_API_ENTITY_DIRS) private readonly dirs: SelfApiEntityDirs,
  ) {}

  onModuleInit(): void {
    this.approvals.register("self-api-edit", this);
  }

  /**
   * A record cut off mid-apply (approved but still open, or a delete left `applying`) is failed
   * and reported, never applied again. Only the primary, so a second instance cannot fail a
   * change being applied right now.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (!isPrimaryInstance()) return;
    try {
      const approved = new Set(
        (await this.approvals.list("approved"))
          .filter((a) => a.kind === "self-api-edit")
          .map((a) => a.runId),
      );
      for (const record of await this.store.list()) {
        const interrupted =
          record.state === "applying" || (record.state === "proposed" && approved.has(record.id));
        if (!interrupted) continue;
        await this.finish(
          record,
          "failed",
          "ZIBBY se zastavil během provádění; změna se neopakuje, ověř stav entity",
        );
      }
    } catch {
      // Boot must not depend on this sweep; the records stay as they are.
    }
  }

  async propose(
    op: SelfApiOperation,
    change: SelfApiChange,
    conversationId?: string,
  ): Promise<{ proposalId: string; approvalId: string; referrers: string[] }> {
    const record = await this.prepare(op, change, conversationId);
    await this.store.save(record);
    const approval = await this.approvals.requestApproval({
      runId: record.id,
      kind: "self-api-edit",
      skill: "self-api",
      action: op.name,
      detail: describeProposal(op, record),
      risk: risk(record),
    });
    // Under the resume lock, onto the stored record: an approval decided meanwhile keeps its state.
    await withPathLock(`self-api-proposal:${record.id}`, async () => {
      await this.store.save({ ...(await this.store.get(record.id)), approvalId: approval.id });
    });
    return { proposalId: record.id, approvalId: approval.id, referrers: record.referrers };
  }

  /** The operator's interactive delete: snapshot, then delete at once. */
  async deleteNow(
    op: SelfApiOperation,
    params: Record<string, string>,
    conversationId?: string,
  ): Promise<{ proposalId: string; referrers: string[]; error?: string }> {
    const record = await this.prepare(op, { params, body: {} }, conversationId);
    // Throws when the record cannot be written: then nothing is deleted.
    await this.store.save({ ...record, state: "applying" });
    const error = await this.execute(op, record);
    await this.finish(record, error ? "failed" : "applied", error, op);
    return {
      proposalId: record.id,
      referrers: record.referrers,
      ...(error ? { error } : {}),
    };
  }

  async resume(runId: string): Promise<void> {
    await withPathLock(`self-api-proposal:${runId}`, async () => {
      const record = await this.store.get(runId).catch(() => null);
      if (!record) {
        await this.report("self-api-write-failed", `Schválený návrh ${runId} nejde přečíst`, {});
        return;
      }
      if (record.state !== "proposed") return;
      const op = buildSelfApiCatalog().get(record.op);
      if (!op) {
        await this.finish(record, "failed", `operace ${record.op} už neexistuje`);
        return;
      }
      try {
        const stale = await this.staleReason(op, record);
        if (stale) {
          await this.finish(record, "stale", stale, op);
          return;
        }
        await this.store.save({ ...record, state: "applying" });
        const error = await this.execute(op, record);
        await this.finish(record, error ? "failed" : "applied", error, op);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.finish(record, "failed", message, op);
      }
    });
  }

  async cancel(runId: string): Promise<void> {
    await withPathLock(`self-api-proposal:${runId}`, async () => {
      const record = await this.store.get(runId).catch(() => null);
      if (record?.state !== "proposed") return;
      await this.store.save({ ...record, state: "rejected", decidedAt: new Date().toISOString() });
    });
  }

  /** The record of a change as things stand now; throws when it cannot be made. */
  private async prepare(
    op: SelfApiOperation,
    { params, body }: SelfApiChange,
    conversationId: string | undefined,
  ): Promise<SelfApiProposal> {
    const kind = op.destructive ? "delete" : op.create ? "create" : "update";
    let before: Record<string, unknown> = {};
    let referrers: string[] = [];
    if (kind === "create") {
      if (await this.exists(op, String(body.id))) {
        throw new SelfApiRefusal(`Id „${String(body.id)}" už existuje.`);
      }
    } else {
      const current = await readCurrent(this.client, op.currentOp!, params);
      if (kind === "delete") {
        assertDeletable(op, current);
        before = current;
        referrers = await findReferrers(this.client, op.router, params.id!);
      } else {
        before = Object.fromEntries(
          Object.keys(body)
            .filter((key) => current[key] !== undefined)
            .map((key) => [key, current[key]]),
        );
      }
    }
    return {
      id: `selfapi-${Date.now()}-${randomUUID().slice(0, 8)}`,
      op: op.name,
      kind,
      params,
      body,
      before,
      referrers,
      state: "proposed",
      ...(conversationId ? { conversationId } : {}),
      requestedAt: new Date().toISOString(),
    };
  }

  /** Whether the id is taken; throws when that cannot be told. */
  private async exists(op: SelfApiOperation, id: string): Promise<boolean> {
    const res = await probe(this.client, op.currentOp!, { id });
    if (res?.status === 404) return false;
    if (res && res.status >= 200 && res.status < 300) return true;
    throw new Error(`nepodařilo se ověřit, že id „${id}" je volné`);
  }

  /** Why an approved change no longer applies to what is there now, if it does not. */
  private async staleReason(
    op: SelfApiOperation,
    record: SelfApiProposal,
  ): Promise<string | undefined> {
    if (record.kind === "create") {
      return (await this.exists(op, String(record.body.id))) ? "id je mezitím obsazené" : undefined;
    }
    const current = await readCurrent(this.client, op.currentOp!, record.params);
    const moved =
      record.kind === "delete"
        ? !isDeepStrictEqual(definition(current), definition(record.before))
        : Object.keys(record.body).some(
            (key) => !isDeepStrictEqual(current[key], record.before[key]),
          );
    if (moved) return "mezitím změněno";
    if (record.kind === "delete") assertDeletable(op, current);
    return undefined;
  }

  /** Perform the change; returns why it failed, or `undefined`. */
  private async execute(
    op: SelfApiOperation,
    record: SelfApiProposal,
  ): Promise<string | undefined> {
    const route = this.client(op.router, op.route);
    if (!route) return `operace ${op.name} nemá klienta`;
    try {
      if (record.kind === "delete") await this.copyFiles(op, record);
      const res = await route(
        record.kind === "delete"
          ? { params: record.params }
          : record.kind === "create"
            ? { body: record.body }
            : { params: record.params, body: record.body },
      );
      return res.status >= 200 && res.status < 300 ? undefined : `HTTP ${res.status}`;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  /** Byte-for-byte copy of what the delete removes (folders whole), next to the record. */
  private async copyFiles(op: SelfApiOperation, record: SelfApiProposal): Promise<void> {
    if (!(op.router in ENTITY_FILES)) return;
    const router = op.router as keyof SelfApiEntityDirs;
    for (const source of ENTITY_FILES[router](record.params.id!)) {
      const from = path.join(this.dirs[router], source.path);
      try {
        await fs.stat(from);
      } catch (error) {
        if (source.optional && (error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      await fs.cp(from, path.join(this.store.filesDir(record.id), source.path), {
        recursive: true,
      });
    }
  }

  /** Store the outcome and report it; never throws (the change has already happened or not). */
  private async finish(
    record: SelfApiProposal,
    state: "applied" | "stale" | "failed",
    error?: string,
    op?: SelfApiOperation,
  ): Promise<void> {
    await this.store
      .save({
        ...record,
        state,
        decidedAt: new Date().toISOString(),
        ...(error ? { error } : {}),
      })
      .catch(() => undefined);
    const what = op?.summary ?? record.op;
    const refs = {
      action: record.op,
      ...(record.approvalId ? { approvalId: record.approvalId } : {}),
    };
    if (state === "applied") {
      const how = record.approvalId ? "schváleno" : "z chatu";
      await this.report("self-api-write", `Změna konfigurace (${how}): ${what}`, refs);
      return;
    }
    const subject = record.approvalId ? "Schválená změna" : "Změna z chatu";
    const why = state === "stale" ? "mezitím změněno" : error;
    await this.report("self-api-write-failed", `${subject} se nepoužila (${why}): ${what}`, refs);
  }

  private async report(
    kind: "self-api-write" | "self-api-write-failed",
    summary: string,
    refs: { action?: string; approvalId?: string },
  ): Promise<void> {
    try {
      await this.activity.record({ kind, summary, refs });
    } catch {
      // best effort
    }
  }
}
