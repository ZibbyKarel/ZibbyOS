import { lstat, realpath, rm, rmdir } from "node:fs/promises";
import * as path from "node:path";
import { type DownloadItem } from "@zibby/contracts";
import { resolveFolder } from "./destination";
import { TORRENT_PART_SUFFIX, removePart } from "./transfer";

/*
 * Deleting what a download wrote. Paths come only from the stored record, must lie in the item's own
 * folder without passing a link, and a file another record points at is left alone.
 */

/** What may be deleted for one item; built by {@link planDeletion}, which touches nothing. */
export interface DeletionPlan {
  /** Regular files: the finished file, the partial one, or a torrent folder's own files. */
  files: string[];
  /** A torrent's staging folder (its own, whole). */
  staging: string | null;
  /** A torrent's published folder and its subfolders: removed only when empty, deepest first. */
  folders: string[];
}

const fold = (file: string) => file.normalize("NFD").toLowerCase();

/** `null` only when nothing is there; any other problem throws. */
const statOrNull = (file: string) =>
  lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });

/** Every path the given records point at. */
export function claimedPaths(items: Iterable<DownloadItem>): Set<string> {
  const claimed = new Set<string>();
  for (const { path: finished, partPath, files } of items) {
    if (partPath !== null) claimed.add(fold(partPath));
    if (finished === null) continue;
    claimed.add(fold(finished));
    for (const file of files ?? []) claimed.add(fold(path.join(finished, file)));
  }
  return claimed;
}

/**
 * Check everything `item` claims to have written into `folder`. Throws (the record must then stay)
 * when any of it cannot be proven to be the item's own; what is already gone is left out.
 */
export async function planDeletion(
  item: DownloadItem,
  folder: string,
  home: string,
  denied: readonly string[],
): Promise<DeletionPlan> {
  const plan: DeletionPlan = { files: [], staging: null, folders: [] };
  const { partPath, path: finished } = item;
  if (partPath === null && finished === null) return plan;
  if (item.acceptedAt === null)
    throw new Error("it was never started, so its files are not trusted");
  if ((await resolveFolder(folder, home, denied).catch(() => null)) !== folder)
    throw new Error("the destination folder is a link or not allowed");
  const direct = (file: string) => {
    if (path.resolve(file) !== file || path.dirname(file) !== folder)
      throw new Error("a stored path lies outside the destination folder");
  };
  const notALink = async (file: string) => {
    const stat = await statOrNull(file);
    if (stat?.isSymbolicLink()) throw new Error(`${path.basename(file)} is a link`);
    return stat;
  };

  if (partPath !== null) {
    direct(partPath);
    if (!partPath.endsWith(".part")) throw new Error("the stored partial file is not one");
    const stat = await notALink(partPath);
    if (stat?.isDirectory()) {
      if (item.providerId !== "torrent" || !partPath.endsWith(TORRENT_PART_SUFFIX))
        throw new Error("the stored partial file is a folder");
      plan.staging = partPath;
    } else if (stat) plan.files.push(partPath);
  }

  if (finished === null) return plan;
  direct(finished);
  const stat = await notALink(finished);
  if (!stat) return plan;
  if (stat.isFile()) {
    if (item.size !== null && stat.size !== item.size)
      throw new Error("the file is not the downloaded one (its size differs)");
    plan.files.push(finished);
    return plan;
  }
  if (!stat.isDirectory() || item.providerId !== "torrent" || !item.files?.length)
    throw new Error("the list of files in this folder is not recorded, delete it yourself");
  const folders = new Set([finished]);
  for (const relative of item.files) {
    const parts = relative.split("/");
    if (path.isAbsolute(relative) || parts.some((p) => p === "" || p === "." || p === ".."))
      throw new Error("a stored file name points outside the torrent's folder");
    const file = path.join(finished, relative);
    for (let dir = path.dirname(file); dir !== finished; dir = path.dirname(dir)) folders.add(dir);
    const own = await notALink(file);
    if (!own) continue;
    if (!own.isFile() || (await realpath(path.dirname(file))) !== path.dirname(file))
      throw new Error(`${relative} is not a plain file of the torrent`);
    plan.files.push(file);
  }
  plan.folders = [...folders].sort((a, b) => b.length - a.length);
  return plan;
}

/** Delete what the plan names, except what `claimed` holds; returns how many were left for that. */
export async function runDeletion(plan: DeletionPlan, claimed: Set<string>): Promise<number> {
  let kept = 0;
  for (const file of plan.files) {
    if (claimed.has(fold(file))) kept++;
    else await rm(file, { force: true });
  }
  if (plan.staging !== null) {
    if (claimed.has(fold(plan.staging))) kept++;
    else await removePart(plan.staging, { folder: true });
  }
  for (const dir of plan.folders)
    await rmdir(dir).catch((error: NodeJS.ErrnoException) => {
      // Something else lives there (or it is gone): not ours to remove.
      if (!["ENOTEMPTY", "EEXIST", "ENOENT", "ENOTDIR"].includes(error.code ?? "")) throw error;
    });
  return kept;
}
