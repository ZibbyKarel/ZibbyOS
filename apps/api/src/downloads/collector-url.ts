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
