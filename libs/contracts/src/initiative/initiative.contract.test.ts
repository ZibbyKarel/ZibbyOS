import { describe, expect, it } from "vitest";
import { initiativeContract } from "./initiative.contract";
import { WatchItemSchema, WatchlistSchema } from "./initiative.schema";

const item = {
  id: "deps",
  topic: "Security advisories for my dependencies",
  source: { kind: "osv", ecosystem: "npm" },
  cadence: "daily",
};

describe("initiative contract", () => {
  it("has one read route and no write routes", () => {
    expect(Object.keys(initiativeContract)).toEqual(["getInitiative"]);
    expect(initiativeContract.getInitiative.method).toBe("GET");
    expect(initiativeContract.getInitiative.path).toBe("/api/initiative");
  });
});

describe("WatchlistSchema", () => {
  it("defaults: budget 20, minSeverity high, enabled, empty relevance; tolerates note keys", () => {
    const w = WatchlistSchema.parse({ title: "Watchlist", items: [item] });
    expect(w.maxObservationsPerDay).toBe(20);
    expect(w.items[0]).toMatchObject({ minSeverity: "high", enabled: true, relevance: "" });
  });

  it("an empty note is an empty watchlist", () => {
    expect(WatchlistSchema.parse({}).items).toEqual([]);
  });

  it("rejects unknown item keys, other sources, duplicate ids and unpinned packages", () => {
    expect(WatchItemSchema.safeParse({ ...item, sneaky: 1 }).success).toBe(false);
    expect(
      WatchItemSchema.safeParse({ ...item, source: { kind: "web", ecosystem: "npm" } }).success,
    ).toBe(false);
    expect(WatchlistSchema.safeParse({ items: [item, item] }).success).toBe(false);
    const pkgs = (packages: string[]) =>
      WatchItemSchema.safeParse({ ...item, source: { ...item.source, packages } }).success;
    expect(pkgs(["lodash@4.17.20", "@nestjs/core@10.0.0"])).toBe(true);
    expect(pkgs(["lodash"])).toBe(false);
    expect(pkgs(["lodash@^4"])).toBe(false);
  });
});
