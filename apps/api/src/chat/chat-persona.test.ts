import { describe, expect, it } from "vitest";
import {
  CHAT_GOVERNOR_PROMPT,
  CHAT_PERSONAS,
  buildChatPrompt,
  resolvePersonaPrompt,
} from "./chat-persona";

const customPersonas = [{ id: "custom-abc", name: "Pirát", prompt: "Mluv jako pirát." }];

describe("resolvePersonaPrompt (todo-23)", () => {
  it("picks a custom persona by id", () => {
    expect(resolvePersonaPrompt({ chatPersona: "custom-abc", customPersonas })).toBe(
      "Mluv jako pirát.",
    );
  });

  it("picks a built-in persona", () => {
    expect(resolvePersonaPrompt({ chatPersona: "concise", customPersonas })).toBe(
      CHAT_PERSONAS.concise,
    );
  });

  it("falls back to jarvis for an unknown id", () => {
    expect(resolvePersonaPrompt({ chatPersona: "custom-gone" })).toBe(CHAT_PERSONAS.jarvis);
    expect(resolvePersonaPrompt({ chatPersona: "toString" })).toBe(CHAT_PERSONAS.jarvis);
  });
});

describe("buildChatPrompt", () => {
  it("layers a custom persona prompt over the constant governor", () => {
    const prompt = buildChatPrompt({ chatPersona: "custom-abc", customPersonas });
    expect(prompt).toBe(`Mluv jako pirát.\n\n${CHAT_GOVERNOR_PROMPT}`);
  });
});
