import { API_URL } from "../../state/api";

export type FileKind = "image" | "markdown" | "html" | "text" | "other";

const KINDS: Record<Exclude<FileKind, "other">, readonly string[]> = {
  image: ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"],
  markdown: ["md", "markdown"],
  html: ["html", "htm"],
  text: [
    "txt",
    "json",
    "yaml",
    "yml",
    "ts",
    "tsx",
    "js",
    "mjs",
    "css",
    "csv",
    "log",
    "py",
    "sh",
    "toml",
    "xml",
  ],
};

/** URL of the API's raw-file route for a registered chat file. */
export const chatFileUrl = (fileId: string): string => `${API_URL}/api/files/${fileId}`;

/** Basename of a path. */
export const fileName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

/** How the side panel renders a file, from its extension (case-insensitive). */
export function fileKind(path: string): FileKind {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "other";
  const ext = name.slice(dot + 1).toLowerCase();
  for (const [kind, exts] of Object.entries(KINDS)) {
    if (exts.includes(ext)) return kind as FileKind;
  }
  return "other";
}
