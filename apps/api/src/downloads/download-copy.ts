import { cp, lstat, rm } from "node:fs/promises";
import * as path from "node:path";
import { type DownloadItem } from "@zibby/contracts";
import { type FreeBytes, MAX_NAME_TRIES, assertSpace } from "./transfer";
import { assertWritableFile, numberedName } from "./destination";
import { DownloadError } from "./download-error";
import { rethrowInvalid } from "./download-item";
import { DownloadConflictError } from "./downloads.errors";

export interface CopyContext {
  home: string;
  freeBytes: FreeBytes;
  /** Disk space running transfers still need. */
  reservedBytes: number;
  deniedRoots: () => Promise<string[]>;
}

/** Copy `source` under the first free name in `folder`; never overwrites. */
export async function copyIntoFolder(
  item: DownloadItem,
  source: string,
  folder: string,
  recursive: boolean,
  { home, freeBytes, reservedBytes, deniedRoots }: CopyContext,
): Promise<string> {
  await assertSpace(
    {
      folder,
      freeBytes,
      reservedBytes,
    },
    item.state === "done" ? (item.size ?? item.receivedBytes) : item.receivedBytes,
  ).catch((error: unknown) => {
    if (error instanceof DownloadError) throw new DownloadConflictError(error.message);
    throw error;
  });
  const denied = await deniedRoots();
  for (let n = 0; n < MAX_NAME_TRIES; n++) {
    const target = path.join(folder, numberedName(path.basename(source), n));
    await assertWritableFile(target, home, denied).catch(rethrowInvalid);
    if ((await lstat(target).catch(() => null)) !== null) continue;
    try {
      await cp(source, target, { recursive, errorOnExist: true, force: false });
      return target;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "error";
      if (code === "EEXIST" || code === "ERR_FS_CP_EEXIST") continue;
      // Half a copy is ours to remove; the source is never touched.
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
      throw new DownloadConflictError(`The file could not be copied (${code})`);
    }
  }
  throw new DownloadConflictError("No free file name found");
}
