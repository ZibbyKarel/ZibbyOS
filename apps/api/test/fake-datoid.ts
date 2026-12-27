/**
 * BUILT, not recorded: no request was sent to Datoid (its download host is blocked by the ISP's DNS
 * here). The field names follow JDownloader's `DatoidCz` plugin and the 2026-12-26 hosters research.
 */
export const PAGE_URL = "https://datoid.cz/aB3dE9/sample-file-bin";
export const DETAILS_URL = `https://api.datoid.cz/v1/get-file-details?url=${encodeURIComponent(PAGE_URL)}`;
export const REQUEST_URL = "https://datoid.cz/f/aB3dE9/sample-file-bin?request=1";
export const DOWNLOAD_URL = "https://s01.dynet.cz/get/x/sample-file.bin?hash=x";

export const details = { files: [{ filename: "sample-file.bin", filesize_bytes: 1048576 }] };
export const link = (wait = 0) => ({ download_link: DOWNLOAD_URL, wait });
