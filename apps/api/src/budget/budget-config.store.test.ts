import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BudgetConfigStore } from "./budget-config.store";

describe("BudgetConfigStore.read", () => {
  let dir: string;
  let file: string;
  let store: BudgetConfigStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "budget-config-"));
    file = path.join(dir, "budget.json");
    store = new BudgetConfigStore(file);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("a missing file is no caps", async () => {
    expect(await store.read()).toEqual({});
  });

  it("round-trips a written config", async () => {
    await store.write({ pauseAtRollingPct: 80 });
    expect(await store.read()).toEqual({ pauseAtRollingPct: 80 });
  });

  it("throws on garbage, an invalid config or an unreadable file (fail closed)", async () => {
    await fs.writeFile(file, "{nope");
    await expect(store.read()).rejects.toThrow(/budget\.json/);
    await fs.writeFile(file, JSON.stringify({ pauseAtRollingPct: "lots" }));
    await expect(store.read()).rejects.toThrow(/budget\.json/);
    await fs.rm(file);
    await fs.mkdir(file);
    await expect(store.read()).rejects.toThrow(/budget\.json/);
  });
});
