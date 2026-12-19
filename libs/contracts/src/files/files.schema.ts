import { z } from "zod";
import { ChatFileIdSchema } from "../chat/chat.schema";

/** An absolute path the operator asks about (folder to list / file to open). */
export const LocalPathSchema = z.string().min(1).max(4096);

/** `GET /api/folders?path=` — omitted path = the home directory (the default browse root). */
export const FolderQuerySchema = z.object({ path: LocalPathSchema.optional() });
export type FolderQuery = z.infer<typeof FolderQuerySchema>;

/** One visible entry of a listed folder (hidden / denied entries are never listed). */
export const FolderEntrySchema = z.object({
  name: z.string(),
  /** Canonical (realpath) absolute path of the entry. */
  path: z.string(),
  kind: z.enum(["file", "dir"]),
  /** Bytes; files only. */
  size: z.number().int().nonnegative().optional(),
  /** Last modification, ISO 8601. */
  modified: z.string(),
  /** The chat side panel can render it (image / markdown / text / html) — else it opens in the default app. */
  openable: z.boolean(),
});
export type FolderEntry = z.infer<typeof FolderEntrySchema>;

/** One clickable breadcrumb segment, root first. */
export const FolderCrumbSchema = z.object({ name: z.string(), path: z.string() });
export type FolderCrumb = z.infer<typeof FolderCrumbSchema>;

export const FolderListingSchema = z.object({
  /** Canonical (realpath) absolute path of the listed folder. */
  path: z.string(),
  /** Parent folder, or null at the browse root. */
  parent: z.string().nullable(),
  /** Breadcrumb from the browse root down to (and including) this folder. */
  crumbs: z.array(FolderCrumbSchema),
  /** Directories first, then files, each by name. */
  entries: z.array(FolderEntrySchema),
  /** True when the folder had more entries than the listing cap. */
  truncated: z.boolean(),
});
export type FolderListing = z.infer<typeof FolderListingSchema>;

/** `POST /api/files` — register a file for the side panel (same policy as `show_file`). */
export const RegisterFileBodySchema = z.object({ path: LocalPathSchema });
export type RegisterFileBody = z.infer<typeof RegisterFileBodySchema>;

export const RegisteredFileSchema = z.object({ fileId: ChatFileIdSchema, path: z.string() });
export type RegisteredFile = z.infer<typeof RegisteredFileSchema>;

/**
 * `POST /api/folders/rename` — rename one entry within its own folder. `name` is a bare file
 * name (no `/`, `\`, NUL, `.` / `..`, not empty); an existing target is a 409.
 */
export const RenameEntryBodySchema = z.object({
  path: LocalPathSchema,
  name: z.string().min(1).max(255),
});
export type RenameEntryBody = z.infer<typeof RenameEntryBodySchema>;

export const RenamedEntrySchema = z.object({
  /** Canonical absolute path the entry has now. */
  path: z.string(),
  name: z.string(),
});
export type RenamedEntry = z.infer<typeof RenamedEntrySchema>;

/** Most sources one paste may carry. */
export const MAX_PASTE_SOURCES = 200;

/**
 * `POST /api/folders/paste` — copy or move (cut + paste) `sources` into the folder
 * `destination`. Folders go along recursively. A name that is already taken in the destination
 * never overwrites: both modes take the next free name ("a copy.md", "a copy 2.md"). Moving
 * an entry into the folder it already lives in is a no-op; moving / copying a folder into itself
 * or one of its descendants is a 400.
 */
export const PasteBodySchema = z.object({
  mode: z.enum(["copy", "move"]),
  sources: z.array(LocalPathSchema).min(1).max(MAX_PASTE_SOURCES),
  destination: LocalPathSchema,
});
export type PasteBody = z.infer<typeof PasteBodySchema>;

export const PasteResultSchema = z.object({
  /** One row per source (nested sources are folded into their ancestor and not listed). */
  items: z.array(z.object({ from: z.string(), to: z.string() })),
});
export type PasteResult = z.infer<typeof PasteResultSchema>;
