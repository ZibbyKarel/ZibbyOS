/** Cache keys for downloads, dependency-free so `runEvents` can import them without a cycle. */
export function getDownloadsRootKey() {
  return ["downloads"] as const;
}

export function getDownloadBatchesQueryKey() {
  return ["downloads", "batches"] as const;
}

export function getDownloadBatchQueryKey(id: string) {
  return ["downloads", "batch", id] as const;
}

export function getDownloadCollectorQueryKey() {
  return ["downloads", "collector"] as const;
}

export function getDownloadAccountsQueryKey() {
  return ["downloads", "accounts"] as const;
}

export function getDownloadControlQueryKey() {
  return ["downloads", "control"] as const;
}

export function getDownloadProvidersQueryKey() {
  return ["downloads", "providers"] as const;
}
