import { API_URL } from "../../state/api";
import { fileName } from "../files/fileUrl";

export type PreviewKind = "image" | "pdf" | "model";

const EXTENSIONS: Record<PreviewKind, readonly string[]> = {
  image: ["png", "jpg", "jpeg", "webp"],
  pdf: ["pdf"],
  model: ["stl", "3mf"],
};

/** What a run file previews as, from its extension (case-insensitive); null = not previewable. */
export function previewKind(path: string): PreviewKind | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  for (const [kind, exts] of Object.entries(EXTENSIONS)) {
    if (exts.includes(ext)) return kind as PreviewKind;
  }
  return null;
}

/** The API route that streams one previewable file of a workflow run (path relative to the run root). */
export const runFileUrl = (runId: string, relPath: string): string =>
  `${API_URL}/api/tasks/runs/${encodeURIComponent(runId)}/file?path=${encodeURIComponent(relPath)}`;

/** Per kind, how many previews one run shows (a book can hold hundreds of page images). */
const LIMITS: Record<PreviewKind, number> = { image: 6, pdf: 2, model: 2 };

export interface PreviewEntry {
  runId: string;
  path: string;
}

/** A run plus the sub-runs its `workflow` / `parallel` phases spawned (one level), run itself first. */
export function runAndChildIds(run: {
  runId: string;
  stageRuns?: readonly { childRunId?: string }[];
  pendingChild?: { childRunId: string };
  pendingBranches?: { branches: readonly { childRunId?: string }[] };
}): string[] {
  const ids = [
    run.runId,
    ...(run.stageRuns ?? []).map((s) => s.childRunId),
    run.pendingChild?.childRunId,
    ...(run.pendingBranches?.branches ?? []).map((b) => b.childRunId),
  ];
  return [...new Set(ids.filter((id): id is string => !!id))];
}

/** Agent working screenshots (`shot-*`, `page-*`) are evidence, not a deliverable — never previewed. */
const isWorkingShot = (path: string): boolean => /^(shot|page)-/i.test(path.split("/").pop() ?? "");

/**
 * Previewable files of several run listings (parent first), grouped by kind and capped. A file
 * delivered into both a child and its parent (same name and size) is shown once.
 */
export function previewFiles(
  listings: readonly {
    runId: string;
    entries: readonly { path: string; kind: "file" | "dir"; size?: number }[];
  }[],
): Record<PreviewKind, PreviewEntry[]> {
  const out: Record<PreviewKind, PreviewEntry[]> = { image: [], pdf: [], model: [] };
  const seen = new Set<string>();
  for (const { runId, entries } of listings) {
    for (const e of entries) {
      const kind = e.kind === "file" ? previewKind(e.path) : null;
      if (!kind || out[kind].length >= LIMITS[kind]) continue;
      if (kind === "image" && isWorkingShot(e.path)) continue;
      const key = `${e.path.split("/").pop()}:${e.size ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out[kind].push({ runId, path: e.path });
    }
  }
  return out;
}

/** A file size for a listing row (`2.4 KB`). */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * What the output page shows for a file picked from the run's listing:
 * - `default` — nothing picked, or the run's own output file: the page's usual content;
 * - `preview` — an image / PDF / 3D model, streamed by the run file route;
 * - `artifact` — a text file read through the artifact route, which takes a bare,
 *   allowlisted name (it may still 404 → shown as unreadable); a name that occurs in
 *   several phase folders is ambiguous there, so it counts as unreadable up front;
 * - `unreadable` — no route serves it; the run folder has it.
 */
export type RunOutputPick =
  | { kind: "default" }
  | { kind: "preview"; preview: PreviewKind; path: string }
  | { kind: "artifact"; name: string }
  | { kind: "unreadable"; path: string };

export function pickRunOutput(
  selected: string | null,
  files: readonly { path: string }[],
  outputName: string | undefined,
): RunOutputPick {
  if (!selected) return { kind: "default" };
  const name = fileName(selected);
  if (name === outputName) return { kind: "default" };
  const preview = previewKind(selected);
  if (preview) return { kind: "preview", preview, path: selected };
  const unique = files.filter((f) => fileName(f.path) === name).length === 1;
  return unique ? { kind: "artifact", name } : { kind: "unreadable", path: selected };
}
