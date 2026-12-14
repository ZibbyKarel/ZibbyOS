import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DepartmentsStorageService } from "./departments.storage.service";

describe("DepartmentsStorageService — legacy tierDefault key", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "departments-legacy-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("loads a department file that still has tierDefault (strict schema must not brick it) and drops it on write", async () => {
    const old = {
      id: "inc",
      code: "INC",
      name: "Incident Response",
      tagline: "t",
      mandate: "m",
      color: "#f4785c",
      icon: "warn",
      fallback: "orchestrator",
      tierDefault: "ask",
    };
    await fs.writeFile(path.join(dir, "inc.json"), JSON.stringify(old));
    const store = new DepartmentsStorageService(dir);
    await store.onModuleInit();

    const loaded = await store.get("inc");
    expect(loaded).toMatchObject({ id: "inc", name: "Incident Response" });
    expect(loaded).not.toHaveProperty("tierDefault", expect.anything());
    expect((await store.list()).map((d) => d.id)).toContain("inc");

    await store.update("inc", { name: "Incidents" });
    const written = JSON.parse(await fs.readFile(path.join(dir, "inc.json"), "utf8"));
    expect(written.name).toBe("Incidents");
    expect(written).not.toHaveProperty("tierDefault");
  });
});
