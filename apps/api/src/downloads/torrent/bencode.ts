/** Byte strings stay bytes; dictionary keys are latin1 strings. */
export type Bencoded = number | Buffer | Bencoded[] | Map<string, Bencoded>;

export interface BencodeLimits {
  /** Values of any kind, dictionary keys not counted. */
  maxItems: number;
  /** Lists and dictionaries inside each other. */
  maxDepth: number;
}

/**
 * Reads untrusted bencode. Throws on anything malformed or over a limit; bytes after the value are
 * ignored. The `bencode` package that `parse-torrent` uses must never see input that did not pass
 * here: it moves backwards on a negative length and never ends. Strings are views of `bytes`, so a
 * huge one costs nothing. `onValue` gets the position of every value of the outermost dictionary.
 */
export function decodeBencode(
  bytes: Uint8Array,
  { maxItems, maxDepth }: BencodeLimits,
  onValue?: (key: string, start: number, end: number) => void,
): Bencoded {
  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  let items = 0;
  const fail = (why: string): never => {
    throw new Error(`bad bencode at byte ${at}: ${why}`);
  };
  /** What `pattern` captures here; only a few bytes are looked at, however long the input is. */
  const take = (pattern: RegExp, what: string): number => {
    const found = pattern.exec(input.toString("latin1", at, at + 24));
    if (!found) return fail(`not a valid ${what}`);
    const value = Number(found[1]);
    if (!Number.isSafeInteger(value)) fail(`${what} out of range`);
    at += found[0].length;
    return value;
  };
  const string = (): Buffer => {
    const length = take(/^(0|[1-9]\d{0,15}):/, "string length");
    if (length > input.length - at) fail("string longer than the input");
    at += length;
    return input.subarray(at - length, at);
  };
  /** Whether the container ends here; consumes its `e`. */
  const ended = (): boolean => {
    if (at >= input.length) fail("unexpected end");
    if (input[at] !== 0x65) return false;
    at++;
    return true;
  };
  const value = (depth: number): Bencoded => {
    if (++items > maxItems) fail("too many items");
    const kind = String.fromCharCode(input[at] ?? 0);
    if (kind === "i") return take(/^i(0|-?[1-9]\d{0,15})e/, "integer");
    if (kind !== "l" && kind !== "d") return string();
    if (depth >= maxDepth) fail("nested too deeply");
    at++;
    if (kind === "l") {
      const list: Bencoded[] = [];
      while (!ended()) list.push(value(depth + 1));
      return list;
    }
    const map = new Map<string, Bencoded>();
    while (!ended()) {
      const key = string().toString("latin1");
      // Two readers could disagree on which one counts.
      if (map.has(key)) fail("duplicate key");
      const start = at;
      map.set(key, value(depth + 1));
      if (depth === 0) onValue?.(key, start, at);
    }
    return map;
  };
  return value(0);
}
