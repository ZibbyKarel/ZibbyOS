import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InstanceTokenService } from "./instance-token.service";

describe("InstanceTokenService", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("env ZIBBY_INSTANCE_TOKEN wins over the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "instance-token-"));
    try {
      process.env.ZIBBY_INSTANCE_TOKEN = "  from-env \n";
      process.env.ZIBBY_INSTANCE_TOKEN_FILE = join(dir, "instance-token");
      expect(new InstanceTokenService().token()).toBe("from-env");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("honours ZIBBY_INSTANCE_TOKEN_FILE and creates the token there", () => {
    const dir = mkdtempSync(join(tmpdir(), "instance-token-"));
    try {
      delete process.env.ZIBBY_INSTANCE_TOKEN;
      const file = join(dir, "zibby", "instance-token");
      process.env.ZIBBY_INSTANCE_TOKEN_FILE = file;
      const svc = new InstanceTokenService();
      svc.onModuleInit();
      const token = svc.token();
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(readFileSync(file, "utf8").trim()).toBe(token);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
