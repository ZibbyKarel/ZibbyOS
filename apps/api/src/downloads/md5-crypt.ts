import { createHash } from "node:crypto";

const ALPHABET = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** Byte order of the final digest in crypt(3)'s own base64. */
const GROUPS = [
  [0, 6, 12],
  [1, 7, 13],
  [2, 8, 14],
  [3, 9, 15],
  [4, 10, 5],
] as const;

const md5 = (...parts: (Buffer | string)[]) => {
  const hash = createHash("md5");
  for (const part of parts) hash.update(part);
  return hash.digest();
};

const encode = (value: number, length: number) =>
  Array.from({ length }, (_, i) => ALPHABET[(value >> (6 * i)) & 63]).join("");

/**
 * The classic `$1$` MD5 crypt(3). Only because Webshare's login asks for it: it is far too weak to
 * protect a password anywhere else.
 */
export function md5Crypt(password: string, rawSalt: string): string {
  const salt =
    rawSalt
      .replace(/^\$1\$/, "")
      .split("$")[0]
      ?.slice(0, 8) ?? "";
  const key = Buffer.from(password, "utf8");
  const inner = md5(key, salt, key);

  const start: (Buffer | string)[] = [key, "$1$", salt];
  for (let left = key.length; left > 0; left -= 16)
    start.push(inner.subarray(0, Math.min(16, left)));
  for (let bits = key.length; bits > 0; bits >>= 1)
    start.push(bits & 1 ? Buffer.from([0]) : key.subarray(0, 1));
  let digest = md5(...start);

  for (let round = 0; round < 1000; round++) {
    const parts: (Buffer | string)[] = [round & 1 ? key : digest];
    if (round % 3) parts.push(salt);
    if (round % 7) parts.push(key);
    parts.push(round & 1 ? digest : key);
    digest = md5(...parts);
  }

  const byte = (i: number) => digest[i] as number;
  const body = GROUPS.map(([a, b, c]) => encode((byte(a) << 16) | (byte(b) << 8) | byte(c), 4));
  return `$1$${salt}$${body.join("")}${encode(byte(11), 2)}`;
}
