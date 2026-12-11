export interface DiffFile {
  path: string;
  added: number;
  removed: number;
  /** Added, modified or deleted — from git's `new file mode` / `deleted file mode` lines. */
  status: "A" | "M" | "D";
}

/** Per-file `+/-` counts and A/M/D status of a unified diff (`diff --git a/x b/x` sections). */
export function diffFiles(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      cur = { path: m?.[2] ?? line.slice(11), added: 0, removed: 0, status: "M" };
      files.push(cur);
      inHunk = false;
    } else if (cur && !inHunk && line.startsWith("new file mode")) cur.status = "A";
    else if (cur && !inHunk && line.startsWith("deleted file mode")) cur.status = "D";
    else if (cur && line.startsWith("@@")) inHunk = true;
    else if (cur && inHunk) {
      if (line.startsWith("+")) cur.added++;
      else if (line.startsWith("-")) cur.removed++;
    }
  }
  return files;
}
