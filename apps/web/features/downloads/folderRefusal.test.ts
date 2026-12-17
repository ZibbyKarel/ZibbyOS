import { describe, expect, it } from "vitest";
import { isFolderRefusal } from "./folderRefusal";

describe("isFolderRefusal", () => {
  it("tells a refused folder from a link no provider supports", () => {
    const body = (message: string) => ({ status: 422, body: { message } });
    expect(isFolderRefusal(body("Folder not allowed: hidden path"))).toBe(true);
    expect(isFolderRefusal(body("No download provider supports https://x.cz/a"))).toBe(false);
    expect(isFolderRefusal(new Error("boom"))).toBe(false);
    expect(isFolderRefusal(undefined)).toBe(false);
  });
});
