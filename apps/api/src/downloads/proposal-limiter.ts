import {
  type DownloadBatch,
  MAX_OPEN_PROPOSALS,
  MAX_OPEN_PROPOSALS_PER_REQUESTER,
  MAX_PROPOSALS_PER_WINDOW,
  PROPOSAL_WINDOW_MS,
} from "@zibby/contracts";
import { isProposed } from "./download-item";
import { DownloadConflictError } from "./downloads.errors";

/** The caps and the rate limit of agent proposals. In memory: a restart forgets the rate. */
export class ProposalLimiter {
  /** Agent proposals being looked up right now (not stored yet), per requester. */
  private readonly proposing = new Map<string, string[]>();
  /** When each agent last proposed, for the rate limit. */
  private readonly proposedAt = new Map<string, number[]>();

  /**
   * Admit one more proposal of an agent or refuse it with a message the agent can act on. The
   * returned function ends the reservation once the batch is stored (or failed).
   */
  reserve(
    urls: readonly string[],
    agent: string,
    batches: readonly DownloadBatch[],
    linkKey: (url: string) => string,
  ): () => void {
    const keyOf = (links: readonly string[]) =>
      [...new Set(links.map((url) => linkKey(url)))].sort().join("\n");
    const key = keyOf(urls);
    const open = batches.filter(
      (b) => b.requestedBy !== undefined && b.startedAt === null && b.items.some(isProposed),
    );
    const ours = open.filter((b) => b.requestedBy === agent);
    const inFlight = this.proposing.get(agent) ?? [];
    const same = open.find((b) => keyOf(b.items.map((i) => i.url)) === key);
    if (same || inFlight.includes(key))
      throw new DownloadConflictError(
        same
          ? `These links are already proposed (batch ${same.id}) and wait for the operator. Do not propose them again.`
          : "These links are being proposed right now. Do not propose them again.",
      );
    const all = [...this.proposing.values()].reduce((n, keys) => n + keys.length, open.length);
    if (ours.length + inFlight.length >= MAX_OPEN_PROPOSALS_PER_REQUESTER)
      throw new DownloadConflictError(
        `You already have ${MAX_OPEN_PROPOSALS_PER_REQUESTER} download proposals waiting for the operator. ` +
          "Do not propose more until the operator has decided some of them.",
      );
    if (all >= MAX_OPEN_PROPOSALS)
      throw new DownloadConflictError(
        "Too many download proposals are waiting for the operator. Try again after they decided some.",
      );
    const now = Date.now();
    const recent = (this.proposedAt.get(agent) ?? []).filter((t) => t > now - PROPOSAL_WINDOW_MS);
    if (recent.length >= MAX_PROPOSALS_PER_WINDOW)
      throw new DownloadConflictError(
        "You propose downloads too fast. Wait a few minutes before proposing again.",
      );
    this.proposedAt.set(agent, [...recent, now]);
    this.proposing.set(agent, [...inFlight, key]);
    return () => {
      const left = (this.proposing.get(agent) ?? []).filter((k) => k !== key);
      if (left.length > 0) this.proposing.set(agent, left);
      else this.proposing.delete(agent);
    };
  }
}
