import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { EmptyBodySchema, ErrorSchema, IsoDateTimeSchema } from "../common.schema";
import {
  CreateDownloadBatchSchema,
  DownloadBatchSchema,
  DownloadDirSchema,
  DownloadIdSchema,
  DownloadProviderIdSchema,
  MAX_BATCH_ITEMS,
  MAX_LINK_LENGTH,
} from "./download.schema";

const c = initContract();

/**
 * The credential only the operator's desktop app holds. The desktop generates a random secret at each
 * launch and hands the API just its SHA-256 (`ZIBBY_CLIPBOARD_INGEST_HASH`), so nothing an agent can read
 * (the API's environment, its files) lets it present this header.
 */
export const CLIPBOARD_INGEST_HEADER = "x-zibby-clipboard-token";

/** Links one clipboard text may add. */
export const MAX_CLIPBOARD_LINKS_PER_PASTE = 50;
/** Entries the collector holds; when full, new links are refused (nothing collected is dropped). */
export const MAX_COLLECTOR_ENTRIES = 500;

/** One collected link. Nothing else of the clipboard is kept. */
export const CollectorEntrySchema = z.object({
  id: DownloadIdSchema,
  url: z.string().url().max(MAX_LINK_LENGTH),
  providerId: DownloadProviderIdSchema,
  capturedAt: IsoDateTimeSchema,
  /** `clipboard` = caught by the desktop's watch; `manual` = pasted by the operator in the app. */
  source: z.enum(["clipboard", "manual"]),
  /** Where this link goes; absent = the package's, else the default download folder. */
  destination: DownloadDirSchema.optional(),
  packageId: DownloadIdSchema.optional(),
  /** Whether the provider still has the file: `null` = could not tell (offline, timeout); absent = not checked yet. */
  available: z.boolean().nullable().optional(),
});
export type CollectorEntry = z.infer<typeof CollectorEntrySchema>;

/** A named group of collected links with one destination. Its position is its first entry's position. */
export const CollectorPackageSchema = z.object({
  id: DownloadIdSchema,
  name: z.string().trim().min(1).max(200),
  destination: DownloadDirSchema.optional(),
});
export type CollectorPackage = z.infer<typeof CollectorPackageSchema>;

export const CollectorSchema = z.object({
  /** In download order: the topmost is downloaded first. */
  entries: z.array(CollectorEntrySchema).max(MAX_COLLECTOR_ENTRIES),
  packages: z.array(CollectorPackageSchema),
  max: z.number().int().positive(),
});
export type Collector = z.infer<typeof CollectorSchema>;

export const AddClipboardLinksSchema = z
  .object({
    urls: z.array(z.string().max(MAX_LINK_LENGTH)).min(1).max(MAX_CLIPBOARD_LINKS_PER_PASTE),
  })
  .strict();
export type AddClipboardLinks = z.infer<typeof AddClipboardLinksSchema>;

/**
 * Why links were not collected, as counts: never the links themselves. `full > 0` means the collector had no
 * room: those links were refused, not dropped on purpose, and the desktop keeps the clipboard text unhandled
 * and asks again later.
 */
export const AddClipboardLinksResultSchema = z.object({
  added: z.number().int().min(0),
  duplicate: z.number().int().min(0),
  unsupported: z.number().int().min(0),
  full: z.number().int().min(0),
});
export type AddClipboardLinksResult = z.infer<typeof AddClipboardLinksResultSchema>;

export const CollectorIdsSchema = z
  .object({ ids: z.array(DownloadIdSchema).min(1).max(MAX_COLLECTOR_ENTRIES) })
  .strict();

export const CollectorReorderSchema = CollectorIdsSchema;
export const CollectorCreatePackageSchema = z
  .object({
    ids: CollectorIdsSchema.shape.ids,
    name: CollectorPackageSchema.shape.name.optional(),
  })
  .strict();
export const CollectorPatchPackageSchema = z
  .object({
    name: CollectorPackageSchema.shape.name.optional(),
    /** `null` clears the package destination. */
    destination: DownloadDirSchema.nullable().optional(),
  })
  .strict();
export const CollectorMoveSchema = z
  .object({ ids: CollectorIdsSchema.shape.ids, packageId: DownloadIdSchema.nullable() })
  .strict();
export const CollectorDestinationSchema = z
  .object({ ids: CollectorIdsSchema.shape.ids, destination: DownloadDirSchema.nullable() })
  .strict();

export const CollectorToBatchSchema = z
  .object({
    ids: z.array(DownloadIdSchema).min(1).max(MAX_BATCH_ITEMS),
    title: CreateDownloadBatchSchema.shape.title,
    destination: CreateDownloadBatchSchema.shape.destination,
  })
  .strict();
export type CollectorToBatch = z.infer<typeof CollectorToBatchSchema>;

/**
 * The link collector: links of supported services that the operator's desktop caught on the clipboard,
 * waiting to be added to downloads in bulk. Every route, reads included, needs the operator token (the
 * list is the operator's, and so does collecting pasted links); adding from the clipboard needs the desktop's own credential
 * ({@link CLIPBOARD_INGEST_HEADER}) instead. No agent tool, no self-API route reaches any of it.
 */
export const downloadCollectorContract = c.router(
  {
    listCollector: {
      method: "GET",
      path: "/downloads/collector",
      responses: { 200: CollectorSchema, 401: ErrorSchema },
      summary: "List the collected links (operator token)",
    },
    addClipboardLinks: {
      method: "POST",
      path: "/downloads/collector/clipboard",
      body: AddClipboardLinksSchema,
      responses: {
        200: AddClipboardLinksResultSchema,
        401: ErrorSchema,
        409: ErrorSchema,
      },
      summary:
        "Collect links of supported services from the clipboard (the desktop app only; refused while the watch is off)",
    },
    addCollectorLinks: {
      method: "POST",
      path: "/downloads/collector/links",
      body: AddClipboardLinksSchema,
      responses: {
        200: AddClipboardLinksResultSchema,
        401: ErrorSchema,
        409: ErrorSchema,
      },
      summary: "Collect pasted links (operator token; not tied to the clipboard watch)",
    },
    removeCollectorEntries: {
      method: "POST",
      path: "/downloads/collector/remove",
      body: CollectorIdsSchema,
      responses: { 200: CollectorSchema, 401: ErrorSchema, 409: ErrorSchema },
      summary: "Remove collected links",
    },
    clearCollector: {
      method: "POST",
      path: "/downloads/collector/clear",
      body: EmptyBodySchema,
      responses: { 200: CollectorSchema, 401: ErrorSchema, 409: ErrorSchema },
      summary: "Remove every collected link",
    },
    reorderCollector: {
      method: "POST",
      path: "/downloads/collector/reorder",
      body: CollectorReorderSchema,
      responses: {
        200: CollectorSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary:
        "Set the order of the collected links (entries not listed keep their order after the listed ones)",
    },
    createCollectorPackage: {
      method: "POST",
      path: "/downloads/collector/packages",
      body: CollectorCreatePackageSchema,
      responses: {
        200: CollectorSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary: 'Group collected links into a package (default name "Balík N")',
    },
    patchCollectorPackage: {
      method: "PATCH",
      path: "/downloads/collector/packages/:id",
      pathParams: z.object({ id: DownloadIdSchema }),
      body: CollectorPatchPackageSchema,
      responses: {
        200: CollectorSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary: "Rename a package or change its destination (its links follow)",
    },
    moveCollectorEntries: {
      method: "POST",
      path: "/downloads/collector/move",
      body: CollectorMoveSchema,
      responses: {
        200: CollectorSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary: "Move links into a package (they adopt its destination) or out of any package",
    },
    setCollectorDestination: {
      method: "POST",
      path: "/downloads/collector/destination",
      body: CollectorDestinationSchema,
      responses: {
        200: CollectorSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary: "Set or clear the destination of single links",
    },
    collectorToBatch: {
      method: "POST",
      path: "/downloads/collector/batch",
      body: CollectorToBatchSchema,
      responses: {
        201: DownloadBatchSchema,
        401: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
        422: ErrorSchema,
      },
      summary:
        "Add the selected collected links to the end of the download queue (no approval); they leave the collector",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type DownloadCollectorContract = typeof downloadCollectorContract;
