import { describe, expect, it } from "vitest";
import { md5Crypt } from "./md5-crypt";

describe("md5Crypt", () => {
  // Reference values from `openssl passwd -1 -salt <salt> <password>`.
  it.each([
    ["password", "abcdefgh", "$1$abcdefgh$G//4keteveJp0qb8z2DxG/"],
    ["", "salt", "$1$salt$UsdFqFVB.FsuinRDK5eE.."],
    ["a", "x", "$1$x$P8VObTrxaqT4VBmnH06P8."],
    ["příliš žluťoučký", "UX4s1z./", "$1$UX4s1z./$B4N6CwZDuQCDuKbMTsnPC."],
    ["0123456789abcdef0123456789abcdef!", "12345678", "$1$12345678$1o3bV06A8inN8QkbZZ7In/"],
  ])("%j with salt %j", (password, salt, expected) => {
    expect(md5Crypt(password, salt)).toBe(expected);
  });

  it("takes a full `$1$salt$` setting and at most 8 salt characters", () => {
    expect(md5Crypt("password", "$1$abcdefgh$")).toBe(md5Crypt("password", "abcdefghIGNORED"));
  });
});
