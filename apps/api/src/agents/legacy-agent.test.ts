import { describe, expect, it } from "vitest";
import { resolveLegacyAgent } from "./legacy-agent";

const stored = (...ids: string[]) => ({
  get: async (id: string) => {
    if (!ids.includes(id)) throw new Error("AgentNotFound");
    return {};
  },
});

describe("resolveLegacyAgent", () => {
  it("maps an absorbed, no-longer-stored id to its agent with the skill prepended", async () => {
    expect(await resolveLegacyAgent(stored("reviewer"), "code-reviewer", ["tdd"])).toEqual({
      id: "reviewer",
      skills: ["code-reviewer", "tdd"],
    });
    expect(await resolveLegacyAgent(stored(), "fullstack-developer")).toEqual({
      id: "builder",
      skills: ["fullstack-developer"],
    });
  });

  it("leaves a stored agent, a kept id and an unknown id alone", async () => {
    expect(await resolveLegacyAgent(stored("code-reviewer"), "code-reviewer", ["a"])).toEqual({
      id: "code-reviewer",
      skills: ["a"],
    });
    expect(await resolveLegacyAgent(stored("builder"), "builder")).toEqual({
      id: "builder",
      skills: undefined,
    });
    expect(await resolveLegacyAgent(stored(), "nope")).toEqual({ id: "nope", skills: undefined });
  });
});
