/** One start tag: lower-case names, entity-decoded attribute values. */
export interface HtmlTag {
  name: string;
  attrs: Readonly<Record<string, string>>;
  /** Text up to the next tag. */
  text: string;
}

const MAX_TAGS = 50_000;
const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeHtml(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi,
    (all, dec, hex, name) => {
      if (name !== undefined) return ENTITIES[(name as string).toLowerCase()] ?? (all as string);
      const code = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    },
  );
}

/**
 * List the start tags of an untrusted page in one linear pass. It builds no tree and runs nothing;
 * comments and the contents of `<script>` / `<style>` are skipped, so markup hidden there is never
 * mistaken for the page. Enough to find one known form or heading, deliberately not a browser.
 */
export function scanTags(html: string): HtmlTag[] {
  const tags: HtmlTag[] = [];
  let at = 0;
  while (tags.length < MAX_TAGS) {
    const open = html.indexOf("<", at);
    if (open === -1) break;
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      if (end === -1) break;
      at = end + 3;
      continue;
    }
    if (!/[a-z]/i.test(html[open + 1] ?? "")) {
      at = open + 1;
      continue;
    }
    const { name, attrs, end } = readTag(html, open + 1);
    at = end;
    if (name === "script" || name === "style") {
      const close = new RegExp(`</${name}`, "gi");
      close.lastIndex = end;
      const found = close.exec(html);
      if (!found) break;
      at = found.index + 1;
      continue;
    }
    const next = html.indexOf("<", end);
    const text = html.slice(end, next === -1 ? html.length : next);
    tags.push({ name, attrs, text: decodeHtml(text).replace(/\s+/g, " ").trim() });
  }
  return tags;
}

function readTag(html: string, start: number) {
  const until = (from: number, stop: RegExp) => {
    let i = from;
    while (i < html.length && !stop.test(html[i] as string)) i++;
    return i;
  };
  let at = until(start, /[\s/>]/);
  const name = html.slice(start, at).toLowerCase();
  const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
  while (at < html.length && html[at] !== ">") {
    if (/[\s/]/.test(html[at] as string)) {
      at++;
      continue;
    }
    const keyEnd = Math.max(until(at, /[\s/>=]/), at + 1);
    const key = html.slice(at, keyEnd).toLowerCase();
    at = until(keyEnd, /\S/);
    let value = "";
    if (html[at] === "=") {
      at = until(at + 1, /\S/);
      const quote = html[at];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, at + 1);
        value = html.slice(at + 1, close === -1 ? html.length : close);
        at = close === -1 ? html.length : close + 1;
      } else {
        const valueEnd = until(at, /[\s>]/);
        value = html.slice(at, valueEnd);
        at = valueEnd;
      }
    }
    attrs[key] ??= decodeHtml(value);
  }
  return { name, attrs, end: Math.min(at + 1, html.length) };
}
