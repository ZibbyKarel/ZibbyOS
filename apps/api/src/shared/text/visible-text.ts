import { sanitizeInbound } from "./untrusted-envelope";

/** Zero-width, bidi, tag and other characters nobody sees on screen. */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** Agent text as stored: only what the operator can see, then the inbound sanitizer. */
export const visible = (text: string, max: number) =>
  sanitizeInbound(text.replace(INVISIBLE, ""), max);

/** Two names that differ only in case, spacing, width or punctuation are the same name. */
export function normalizedName(name: string): string {
  return name
    .replace(INVISIBLE, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
