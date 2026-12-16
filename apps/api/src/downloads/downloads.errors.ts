export class DownloadNotFoundError extends Error {}
/** The item or batch is not in a state that allows the operation. */
export class DownloadConflictError extends Error {}
/** The request itself cannot be accepted (unsupported link, refused folder). */
export class DownloadInvalidError extends Error {}
