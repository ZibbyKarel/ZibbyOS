import { API_URL } from "../../state/api";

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
      const key = `${e.path.split("/").pop()}:${e.size ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out[kind].push({ runId, path: e.path });
    }
  }
  return out;
}
