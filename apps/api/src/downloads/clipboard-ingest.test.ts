import { createHash } from "node:crypto";
import { CLIPBOARD_INGEST_HEADER } from "@zibby/contracts";
import { describe, expect, it, vi } from "vitest";
import { agentBaseEnv } from "../shared/agent-env";
import {
  CLIPBOARD_INGEST_HASH_ENV,
  hasClipboardCredential,
  rateLimitedLog,
} from "./clipboard-ingest";

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const env = (value?: string) =>
  (value === undefined ? {} : { [CLIPBOARD_INGEST_HASH_ENV]: value }) as NodeJS.ProcessEnv;

describe("hasClipboardCredential", () => {
  it("accepts the secret whose SHA-256 the desktop handed over", () => {
    expect(
      hasClipboardCredential({ [CLIPBOARD_INGEST_HEADER]: "s3cret" }, env(hash("s3cret"))),
    ).toBe(true);
  });

  it("refuses a missing, wrong or repeated header", () => {
    const e = env(hash("s3cret"));
    expect(hasClipboardCredential({}, e)).toBe(false);
    expect(hasClipboardCredential({ [CLIPBOARD_INGEST_HEADER]: "other" }, e)).toBe(false);
    expect(hasClipboardCredential({ [CLIPBOARD_INGEST_HEADER]: ["s3cret", "s3cret"] }, e)).toBe(
      false,
    );
    expect(hasClipboardCredential({ [CLIPBOARD_INGEST_HEADER]: "" }, e)).toBe(false);
  });

  it("the hash itself is not the credential: whoever can read the API's environment cannot add", () => {
    const h = hash("s3cret");
    expect(hasClipboardCredential({ [CLIPBOARD_INGEST_HEADER]: h }, env(h))).toBe(false);
  });

  it("is off when the API was not started by the desktop app (no hash, or a malformed one)", () => {
    expect(hasClipboardCredential({ [CLIPBOARD_INGEST_HEADER]: "s3cret" }, env())).toBe(false);
    expect(hasClipboardCredential({ [CLIPBOARD_INGEST_HEADER]: "s3cret" }, env("s3cret"))).toBe(
      false,
    );
    expect(hasClipboardCredential({ [CLIPBOARD_INGEST_HEADER]: "" }, env(""))).toBe(false);
  });

  it("agent processes do not inherit even the hash", () => {
    process.env[CLIPBOARD_INGEST_HASH_ENV] = hash("x");
    try {
      expect(CLIPBOARD_INGEST_HASH_ENV in agentBaseEnv()).toBe(false);
      expect(CLIPBOARD_INGEST_HASH_ENV in agentBaseEnv({ [CLIPBOARD_INGEST_HASH_ENV]: "y" })).toBe(
        false,
      );
    } finally {
      delete process.env[CLIPBOARD_INGEST_HASH_ENV];
    }
  });
});

describe("rateLimitedLog", () => {
  it("logs the first call, holds back the rest of the window, then says how many it stood for", () => {
    let t = 0;
    const log = vi.fn();
    const warn = rateLimitedLog(log, 60_000, () => t);
    warn();
    warn();
    t = 59_000;
    warn();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenLastCalledWith(1);
    t = 61_000;
    warn();
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenLastCalledWith(3);
  });
});
