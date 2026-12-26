import type { DownloadBatch, DownloadItem, DownloadProviderInfo } from "@zibby/contracts";

const AT = "2026-12-01T10:00:00.000Z";

export const item = (patch: Partial<DownloadItem> = {}): DownloadItem => ({
  id: "i1",
  providerId: "webshare",
  url: "https://webshare.cz/#/file/abc/film",
  name: "film.mkv",
  size: 100_000_000,
  state: "queued",
  acceptedAt: AT,
  receivedBytes: 0,
  bytesPerSec: null,
  wait: null,
  error: null,
  retries: 0,
  partPath: null,
  path: null,
  createdAt: AT,
  updatedAt: AT,
  finishedAt: null,
  ...patch,
});

export const batch = (patch: Partial<DownloadBatch> = {}): DownloadBatch => ({
  id: "b1",
  title: "Filmy",
  destination: "/home/op/Downloads",
  createdAt: AT,
  startedAt: AT,
  approvalId: "ap1",
  expiresAt: null,
  items: [item()],
  ...patch,
});

/** A batch that waits for approval. */
export const proposal = (patch: Partial<DownloadBatch> = {}): DownloadBatch =>
  batch({
    startedAt: null,
    expiresAt: "2026-12-02T10:00:00.000Z",
    items: [
      item({ id: "i1", name: "one.mkv", state: "proposed", acceptedAt: null, size: 1_000_000 }),
      item({ id: "i2", name: "two.mkv", state: "proposed", acceptedAt: null, size: 1_000_000 }),
    ],
    ...patch,
  });

export const PROVIDERS: DownloadProviderInfo[] = [
  {
    id: "webshare",
    name: "Webshare.cz",
    canSearch: true,
    maxParallel: 2,
    resumable: false,
    linkHosts: ["webshare.cz", "www.webshare.cz"],
  },
  {
    id: "fastshare",
    name: "FastShare.cz",
    canSearch: true,
    maxParallel: 1,
    resumable: true,
    linkHosts: ["fastshare.cloud", "www.fastshare.cloud"],
  },
  {
    id: "torrent",
    name: "Torrent",
    canSearch: false,
    maxParallel: 2,
    resumable: true,
    linkHosts: [],
    linkSchemes: ["magnet"],
  },
];

/** A magnet item as the API stores it before the metadata arrives: named by the link alone. */
export const magnetItem = (patch: Partial<DownloadItem> = {}): DownloadItem =>
  item({
    providerId: "torrent",
    url: "magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel",
    name: "Sintel",
    size: null,
    ...patch,
  });
