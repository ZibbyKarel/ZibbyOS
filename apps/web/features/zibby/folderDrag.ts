import type { ChatAbout } from "@zibby/contracts";

/**
 * Drag type the folder panel puts on a dragged entry. Its payload is JSON ({@link DraggedPath}[]).
 * It is deliberately NOT `Files`: the overlay's OS-file drop (an upload) never sees it, and the
 * overlay's own `dropDataType` hook picks it up instead.
 */
export const ZIBBY_PATH_MIME = "application/x-zibby-path";

/** One dragged file-system entry: its absolute (realpath) path and kind. */
export interface DraggedPath {
  path: string;
  kind: "file" | "dir";
}

/** Fills a drag's `dataTransfer` with the entries (+ a plain-text fallback for other apps). */
export function writeDraggedPaths(dataTransfer: DataTransfer, items: DraggedPath[]): void {
  dataTransfer.setData(ZIBBY_PATH_MIME, JSON.stringify(items));
  dataTransfer.setData("text/plain", items.map((i) => i.path).join("\n"));
  dataTransfer.effectAllowed = "copyMove";
}

/** Reads a {@link ZIBBY_PATH_MIME} payload back; anything malformed yields no items. */
export function parseDraggedPaths(raw: string): DraggedPath[] {
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.flatMap((item): DraggedPath[] => {
      if (!item || typeof item !== "object") return [];
      const { path, kind } = item as Record<string, unknown>;
      // A path with a line break could smuggle extra lines into the "about" block.
      if (typeof path !== "string" || path.length === 0 || /[\r\n]/.test(path)) return [];
      return kind === "file" || kind === "dir" ? [{ path, kind }] : [];
    });
  } catch {
    return [];
  }
}

/** `kind` of the chat's "about" context that carries dropped paths. */
export const PATH_ABOUT_KIND = "path";

const ABOUT_LINE = /^(file|folder): (.+)$/;

/** The entries a path-"about" holds (empty for any other about). */
export function aboutPaths(about: ChatAbout | null): DraggedPath[] {
  if (about?.kind !== PATH_ABOUT_KIND || !about.details) return [];
  return about.details.split("\n").flatMap((line): DraggedPath[] => {
    const m = ABOUT_LINE.exec(line);
    return m?.[1] && m[2] ? [{ path: m[2], kind: m[1] === "folder" ? "dir" : "file" }] : [];
  });
}

/** Upper bound of an about's `details` (ChatAboutSchema allows 24 000 chars). */
const MAX_DETAILS = 24_000;

const aboutLine = (i: DraggedPath) => `${i.kind === "dir" ? "folder" : "file"}: ${i.path}`;

const baseName = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

/**
 * The chat "about" context for dropped paths: the model is told (as data, in the about block)
 * which absolute paths the operator means, and what each one is. Dropping again adds to the
 * entries already attached (duplicates collapse). `plural` labels the chip for several entries.
 */
export function pathAbout(
  current: ChatAbout | null,
  dropped: DraggedPath[],
  plural: (count: number) => string,
): ChatAbout {
  const merged = new Map<string, DraggedPath>();
  for (const item of [...aboutPaths(current), ...dropped]) merged.set(item.path, item);
  // `details` is capped by the contract (ChatAboutSchema): keep whole lines that fit.
  const items: DraggedPath[] = [];
  let length = 0;
  for (const item of merged.values()) {
    const line = aboutLine(item);
    if (length + line.length + 1 > MAX_DETAILS) break;
    items.push(item);
    length += line.length + 1;
  }
  const first = items[0];
  return {
    kind: PATH_ABOUT_KIND,
    id: items.length === 1 && first ? first.path.slice(0, 512) : `${items.length} paths`,
    label: items.length === 1 && first ? baseName(first.path).slice(0, 200) : plural(items.length),
    details: items.map(aboutLine).join("\n"),
  };
}
