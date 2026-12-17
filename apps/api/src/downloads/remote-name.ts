/** The usual file-system limit for one name, in UTF-8 bytes. */
const MAX_REMOTE_BYTES = 255;
const MAX_EXT_BYTES = 20;

/** The longest prefix of `text` that fits in `max` UTF-8 bytes, cut between whole characters. */
export function cutBytes(text: string, max: number): string {
  let out = "";
  let size = 0;
  for (const char of text) {
    size += Buffer.byteLength(char);
    if (size > max) break;
    out += char;
  }
  return out;
}

/**
 * Bound a provider- or user-supplied name to 255 UTF-8 bytes, keeping the extension. Linear and
 * cheap: run it as soon as the text enters, before anything else looks at it.
 */
export function capRemoteName(name: string): string {
  if (Buffer.byteLength(name) <= MAX_REMOTE_BYTES) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= MAX_EXT_BYTES ? name.slice(dot) : "";
  const base = ext ? name.slice(0, dot) : name;
  return `${cutBytes(base, MAX_REMOTE_BYTES - Buffer.byteLength(ext))}${ext}`;
}
