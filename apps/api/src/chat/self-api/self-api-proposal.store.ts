import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { EntityFileStore } from "../../shared/file-storage";

export const SELF_API_PROPOSALS_DIR = "SELF_API_PROPOSALS_DIR";

/**
 * One gated (or deleting) self-API change. `before` is what the change was made against: the
 * changed keys of an update, the whole entity of a delete, empty for a create.
 */
export const SelfApiProposalSchema = z.object({
  id: z.string().min(1),
  op: z.string().min(1),
  kind: z.enum(["create", "update", "delete"]),
  params: z.record(z.string(), z.string()),
  body: z.record(z.string(), z.unknown()),
  before: z.record(z.string(), z.unknown()),
  referrers: z.array(z.string()).default([]),
  state: z.enum(["proposed", "applying", "applied", "rejected", "stale", "failed"]),
  conversationId: z.string().optional(),
  approvalId: z.string().optional(),
  requestedAt: z.string(),
  decidedAt: z.string().optional(),
  error: z.string().optional(),
});
export type SelfApiProposal = z.infer<typeof SelfApiProposalSchema>;

const ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

/** One JSON record per proposal; a deleted entity's files sit next to it in `<id>.files/`. */
@Injectable()
export class SelfApiProposalStore extends EntityFileStore<SelfApiProposal> {
  protected readonly fileExt = ".json";
  protected readonly idRegex = ID_REGEX;

  constructor(@Inject(SELF_API_PROPOSALS_DIR) dir: string) {
    super(dir);
  }

  save(proposal: SelfApiProposal): Promise<void> {
    return this.writeEntity(proposal);
  }

  /** Where the file copies of a deleted entity go. */
  filesDir(id: string): string {
    return this.resolveFile(id).replace(/\.json$/, ".files");
  }

  protected idOf(proposal: SelfApiProposal): string {
    return proposal.id;
  }

  protected serialize(proposal: SelfApiProposal): string {
    return `${JSON.stringify(proposal, null, 2)}\n`;
  }

  protected tryParse(raw: string): SelfApiProposal | null {
    return this.parseJson(SelfApiProposalSchema, raw);
  }

  protected compare(a: SelfApiProposal, b: SelfApiProposal): number {
    return a.requestedAt.localeCompare(b.requestedAt);
  }

  protected notFound(id: string): Error {
    return new Error(`Self-API proposal "${id}" not found`);
  }

  protected invalidId(id: string): Error {
    return new Error(`Invalid self-API proposal id "${id}"`);
  }
}
