import { z } from "zod";
import { IsoDateTimeSchema } from "../common.schema";

/** Most links one batch may hold. */
export const MAX_BATCH_ITEMS = 50;

/** Longest link accepted: a magnet carries its name and trackers in the link itself. */
export const MAX_LINK_LENGTH = 8192;

/** Most real files one torrent may hold. */
export const MAX_TORRENT_FILES = 5000;

/** Indexes into a torrent's file list, padding entries counted. */
export const TorrentFileIndexesSchema = z
  .array(z.number().int().nonnegative())
  .min(1)
  .max(MAX_TORRENT_FILES);

/** Ids are path segments and (for a batch) a file name: no dots, no separators. */
export const DownloadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const DownloadProviderIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);

/**
 * - `proposed`: known but not started; only the operator's approval of the batch moves it on.
 * - `queued`: waits for a slot.
 * - `resolving` / `downloading`: holds a slot.
 * - `waiting`: continues by itself at `wait.until`, once ZIBBY is resumed (`zibby-paused`) or once
 *   the operator starts the queue again (`downloads-stopped`).
 * - `paused` / `needs-operator` / `failed` / `cancelled`: stays until the operator acts.
 */
export const DownloadItemStateSchema = z.enum([
  "proposed",
  "queued",
  "resolving",
  "downloading",
  "waiting",
  "paused",
  "done",
  "failed",
  "needs-operator",
  "cancelled",
]);
export type DownloadItemState = z.infer<typeof DownloadItemStateSchema>;

/** Why an item waits, failed or needs the operator. Codes, so a client can translate them. */
export const DownloadReasonSchema = z.enum([
  /** The provider's parallel-download slots are taken. */
  "slots",
  "temporarily-unavailable",
  /** The site offers no free download right now (its per-address limit); tried again later. */
  "free-limit",
  "not-found",
  "password-protected",
  "not-public",
  "captcha",
  "provider-error",
  /** The site no longer looks the way ZIBBY knows it: the provider needs an update. */
  "provider-changed",
  "network",
  /** Not the file: a redirect, an error page or an unexpected status. */
  "bad-response",
  "size-mismatch",
  /** The remote file is no longer the one that was proposed. */
  "file-changed",
  "host-not-allowed",
  /** A torrent nobody is currently sharing: no metadata or no progress from any peer. */
  "no-peers",
  /** The torrent is damaged, or its contents are not allowed. */
  "invalid-torrent",
  "no-space",
  "destination-denied",
  "write-failed",
  /** ZIBBY is paused: no new transfer starts until the operator resumes it. */
  "zibby-paused",
  /** The operator stopped every download: nothing transfers until they start the queue again. */
  "downloads-stopped",
  /** Why an item that never started was cancelled: the operator rejected the batch, … */
  "rejected",
  /** … nobody decided within {@link DOWNLOAD_APPROVAL_TTL_MS}, … */
  "expired",
  /** … the operator approved the batch without this item, … */
  "not-selected",
  /** … or the approved batch could not be started. */
  "start-failed",
]);
export type DownloadReason = z.infer<typeof DownloadReasonSchema>;

/** One involuntary restart that lost bytes; `logRef` is the id of the activity entry that explains it. */
export const DownloadRestartSchema = z.object({
  at: IsoDateTimeSchema,
  reason: z.string().min(1).max(64),
  bytesBefore: z.number().int().nonnegative(),
  logRef: z.string().min(1),
});
export type DownloadRestart = z.infer<typeof DownloadRestartSchema>;

export const DownloadItemSchema = z.object({
  id: DownloadIdSchema,
  providerId: DownloadProviderIdSchema,
  url: z.string().url(),
  /** Sanitised file name; the saved file may carry a numeric suffix (see `path`). */
  name: z.string().min(1),
  /** Absolute folder of this item; absent = the batch's. */
  destination: z.string().min(1).optional(),
  /** The chosen files of a torrent; absent = all of them. */
  selectedFiles: TorrentFileIndexesSchema.optional(),
  /** Size in bytes as the provider reports it; `null` = unknown. */
  size: z.number().int().nonnegative().nullable(),
  /** The rounded size the provider's page shows while `size` is unknown (Sdilej); only for display. */
  approxSize: z.number().int().positive().optional(),
  state: DownloadItemStateSchema,
  /** When the operator's approval accepted the item; `null` = it was never started. */
  acceptedAt: IsoDateTimeSchema.nullable(),
  /**
   * Queue order: the lowest starts first. Absent = the `acceptedAt` time in ms. Skip sets it to
   * now (the end of the queue); the operator may edit it by hand in the batch file.
   */
  position: z.number().finite().optional(),
  receivedBytes: z.number().int().nonnegative(),
  /** Files in a torrent; above 1, `path` is a folder. */
  fileCount: z.number().int().min(1).optional(),
  /** Connected peers of a torrent. */
  peers: z.number().int().nonnegative().optional(),
  /** Current speed, only while `downloading`. */
  bytesPerSec: z.number().int().nonnegative().nullable(),
  /** Set only while `waiting`. */
  wait: z
    .object({
      /** `null` = no known end (`zibby-paused`, `downloads-stopped`). */
      until: IsoDateTimeSchema.nullable(),
      reason: DownloadReasonSchema,
    })
    .nullable(),
  /**
   * Last problem: the cause of `failed` / `needs-operator`, why a proposal was `cancelled`, or what a
   * waiting retry is recovering from.
   */
  error: z.object({ reason: DownloadReasonSchema, message: z.string() }).nullable(),
  /** Automatic retries used since the last start / retry. */
  retries: z.number().int().nonnegative(),
  /** The unfinished `.part` file this item owns. */
  partPath: z.string().nullable(),
  /** Strong ETag of the unfinished part (direct links): the resume asks for the same version. */
  etag: z
    .string()
    .max(200)
    .regex(/^"[\x21\x23-\x7e]*"$/)
    .optional()
    .catch(undefined),
  /** The finished file. */
  path: z.string().nullable(),
  /**
   * The files of a finished torrent whose `path` is a folder, relative to it: all that "delete with
   * files" may delete there. Absent on other items.
   */
  files: z.array(z.string().min(1)).optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  finishedAt: IsoDateTimeSchema.nullable(),
  /** Involuntary restarts that lost bytes, newest last; the operator may delete them by hand. */
  restarts: z.array(DownloadRestartSchema).max(50).optional(),
});
export type DownloadItem = z.infer<typeof DownloadItemSchema>;

/** Remove chosen finished downloads from the history, with or without their files. */
export const RemoveDownloadsSchema = z.strictObject({
  items: z
    .array(z.strictObject({ batchId: DownloadIdSchema, itemId: DownloadIdSchema }))
    .min(1)
    .max(5000),
  deleteFiles: z.boolean(),
});
export type RemoveDownloads = z.infer<typeof RemoveDownloadsSchema>;

export const RemoveDownloadsResultSchema = z.object({
  /** Records removed. */
  removed: z.number().int().min(0),
  /** Files left on disk because another record points at them. */
  kept: z.number().int().min(0),
  /** Items whose record was kept, and why. */
  failed: z.array(
    z.object({
      batchId: DownloadIdSchema,
      itemId: DownloadIdSchema,
      name: z.string(),
      message: z.string(),
    }),
  ),
});
export type RemoveDownloadsResult = z.infer<typeof RemoveDownloadsResultSchema>;

export const ClearDoneDownloadsResultSchema = z.object({ removed: z.number().int().min(0) });

/** The global stop of the queue; persisted, so it survives a restart. */
export const DownloadControlSchema = z.object({ stopped: z.boolean() });
export type DownloadControl = z.infer<typeof DownloadControlSchema>;

/** How many files are being resolved or transferred right now; the desktop reads it. */
export const ActiveDownloadsSchema = z.object({ active: z.number().int().min(0) });
export type ActiveDownloads = z.infer<typeof ActiveDownloadsSchema>;

export const DownloadBatchSchema = z.object({
  id: DownloadIdSchema,
  title: z.string().min(1).max(200),
  /** Absolute destination folder. */
  destination: z.string().min(1),
  createdAt: IsoDateTimeSchema,
  /** When the approved batch was started; `null` = it is a proposal (or a cancelled one). */
  startedAt: IsoDateTimeSchema.nullable(),
  /** The `download-batch` approval deciding this batch; `null` = nothing in it could be proposed. */
  approvalId: z.string().min(1).nullable(),
  /** When an undecided proposal is cancelled. */
  expiresAt: IsoDateTimeSchema.nullable(),
  /**
   * When the activity entry for the end of the batch (every file done, failed or cancelled) was
   * claimed. Written before the entry, so a restart cannot record it twice; absent = not yet.
   */
  endRecordedAt: IsoDateTimeSchema.nullable().optional(),
  /**
   * Who proposed it when it was an agent: a run id, or `chat`. Absent = the operator. Open
   * proposals are capped per requester (`MAX_OPEN_PROPOSALS_PER_REQUESTER`).
   */
  requestedBy: z.string().min(1).max(200).optional(),
  items: z.array(DownloadItemSchema).min(1),
});
export type DownloadBatch = z.infer<typeof DownloadBatchSchema>;

/** Undecided proposals one agent (a run, or the chat) may have at a time. */
export const MAX_OPEN_PROPOSALS_PER_REQUESTER = 5;
/** Undecided agent proposals over all requesters. */
export const MAX_OPEN_PROPOSALS = 20;
/** At most this many proposals per requester within {@link PROPOSAL_WINDOW_MS}, decided or not. */
export const MAX_PROPOSALS_PER_WINDOW = 10;
export const PROPOSAL_WINDOW_MS = 10 * 60_000;

/** Finished batches `GET /downloads/batches` returns next to every open one, unless it asks for more. */
export const DEFAULT_FINISHED_BATCHES = 20;
export const MAX_FINISHED_BATCHES = 200;

export const ListDownloadBatchesQuerySchema = z.object({
  /** How many finished batches (newest first) to add to the open ones. */
  finished: z.coerce.number().int().min(0).max(MAX_FINISHED_BATCHES).optional(),
});

/** How long a proposed batch waits for the operator. */
export const DOWNLOAD_APPROVAL_TTL_MS = 24 * 60 * 60_000;

/** A folder: absolute, or `~` / `~/…`. Where it may point is checked server-side. */
export const DownloadDirSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine((p) => p === "~" || p.startsWith("~/") || p.startsWith("/"), {
    message: "folder must be absolute or start with ~/",
  });

export const SetItemDestinationSchema = z.object({ destination: DownloadDirSchema }).strict();
export type SetItemDestination = z.infer<typeof SetItemDestinationSchema>;

export const CreateDownloadBatchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    urls: z.array(z.string().url().max(MAX_LINK_LENGTH)).min(1).max(MAX_BATCH_ITEMS),
    /** Absent = `systemConfig.defaultDownloadDir`. */
    destination: DownloadDirSchema.optional(),
  })
  .strict();
export type CreateDownloadBatch = z.infer<typeof CreateDownloadBatchSchema>;

/** Largest `.torrent` file taken: its base64 must fit the API's JSON limit of 5 MB. */
export const MAX_TORRENT_FILE_BYTES = 2 * 1024 * 1024;

/** A `.torrent` file as base64. */
const TorrentBase64 = z
  .string()
  .min(1)
  .max(Math.ceil(MAX_TORRENT_FILE_BYTES / 3) * 4)
  .base64();

/** The operator's upload of one `.torrent` file. */
export const UploadTorrentSchema = z
  .object({
    /** The file as base64. */
    torrent: TorrentBase64,
    /** Absent = `systemConfig.defaultDownloadDir`. */
    destination: DownloadDirSchema.optional(),
    /** Indexes from the inspect route; absent = every file. */
    selectedFiles: TorrentFileIndexesSchema.optional(),
  })
  .strict();
export type UploadTorrent = z.infer<typeof UploadTorrentSchema>;

export const InspectTorrentSchema = z.object({ torrent: TorrentBase64 }).strict();

/** What a `.torrent` file holds. `name` and `path` are remote, untrusted text. */
export const TorrentInspectionSchema = z.object({
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  files: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        path: z.string().min(1),
        length: z.number().int().nonnegative(),
      }),
    )
    .max(MAX_TORRENT_FILES),
});
export type TorrentInspection = z.infer<typeof TorrentInspectionSchema>;

/** What the operator approves: part of the `approveApproval` body for a `download-batch`. */
export const DownloadSelectionSchema = z.object({
  /** Absent = every proposed item; the unselected ones are cancelled (`not-selected`). */
  selectedItemIds: z.array(DownloadIdSchema).min(1).max(MAX_BATCH_ITEMS).optional(),
  /** Absent = the proposed folder. */
  destination: DownloadDirSchema.optional(),
});
export type DownloadSelection = z.infer<typeof DownloadSelectionSchema>;

export const DownloadProviderInfoSchema = z.object({
  id: DownloadProviderIdSchema,
  name: z.string().min(1),
  canSearch: z.boolean(),
  /** Parallel downloads without an account. */
  maxParallel: z.number().int().positive(),
  /** Whether an interrupted download can continue without an account. */
  resumable: z.boolean(),
  /**
   * Host names the provider's links live on. The desktop's clipboard watch forwards only links on
   * these hosts; the provider's own matcher still decides what is collected.
   */
  linkHosts: z.array(z.string().min(1).max(253)).max(20),
  /** URL schemes the provider takes, for links that live on no host. */
  linkSchemes: z.array(z.enum(["magnet"])).optional(),
});
export type DownloadProviderInfo = z.infer<typeof DownloadProviderInfoSchema>;

/** One search hit. `name` is remote, untrusted text. */
export const DownloadSearchHitSchema = z.object({
  url: z.string().url(),
  name: z.string(),
  size: z.number().int().nonnegative().nullable(),
  /** The provider shows only a rounded size (e.g. "5MB"). */
  sizeApproximate: z.boolean().optional(),
  passwordProtected: z.boolean(),
});
export type DownloadSearchHit = z.infer<typeof DownloadSearchHitSchema>;
