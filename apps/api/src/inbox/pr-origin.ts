import type { ScheduledTask } from "@zibby/contracts";
import { parsePrUrl } from "../git-host/git-host-url";

/** A task that only acts on an existing PR never opened it. */
function isPrAction(t: ScheduledTask): boolean {
  return Boolean(t.prAddressComments || t.prFixCi || t.prRebase || t.prReview || t.prCiTriage);
}

/**
 * The task that opened a PR: the newest one in the same project whose PR output is this repo and
 * number (a handover or re-run continues the same PR). Matched only on what the server read itself.
 */
export function findPrOriginTask(
  tasks: readonly ScheduledTask[],
  pr: { projectId: string; repo: string; number: number },
): ScheduledTask | undefined {
  const repo = pr.repo.toLowerCase();
  const newest = tasks
    .filter((t) => {
      if (t.projectId !== pr.projectId || isPrAction(t) || !t.outcome?.pr?.url) return false;
      const ref = parsePrUrl(t.outcome.pr.url);
      return ref?.number === pr.number && ref.repo.toLowerCase() === repo;
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
  return tasks.find((t) => t.id === newest?.reworkOfTaskId) ?? newest;
}
