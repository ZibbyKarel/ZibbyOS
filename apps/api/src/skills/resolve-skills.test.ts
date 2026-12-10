import type { Skill } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { resolveSkills } from "./resolve-skills";

const store = {
  get: async (id: string): Promise<Skill> =>
    ({ id, name: id, instructions: `body ${id}` }) as Skill,
  externalFolder: (id: string): string => `/ext/${id}`,
};

describe("resolveSkills", () => {
  it("dedupes ids, keeping the first occurrence order", async () => {
    const resolved = await resolveSkills(store, ["b", "a", "b", "c", "a"]);
    expect(resolved.map((s) => s.id)).toEqual(["b", "a", "c"]);
  });

  it("resolves nothing for no ids", async () => {
    expect(await resolveSkills(store, undefined)).toEqual([]);
  });
});
