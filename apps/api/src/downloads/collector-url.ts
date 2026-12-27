import type { DownloadProvider } from "./providers/provider";

/**
 * Equal for two links to the same file, however they are spelled: the provider's `canonicalKey`. A link
 * without one is compared by `fallback`: the queue takes the parsed address, the link collector normalises more.
 */
export function linkKey(
  providers: readonly DownloadProvider[],
  raw: string,
  fallback: (raw: string) => string = (link) => new URL(link).href,
): string {
  const url = new URL(raw);
  const provider = providers.find((p) => p.matches(url));
  const key = provider?.canonicalKey?.(url);
  return provider && key ? `${provider.id}:${key}` : fallback(raw);
}

/**
 * One form for "the same link": lower-case host without `www.`, no trailing slash, query and fragment kept
 * (Webshare's address form carries the file in the fragment). Used to skip links already collected or queued.
 */
export function normalizeLinkUrl(raw: string): string {
  const url = new URL(raw);
  const host = url.hostname.replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${host}${path}${url.search}${url.hash}`;
}
