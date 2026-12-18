import { describe, expect, it } from "vitest";
import { builtinCommands, customCommand } from "./chat-commands.registry";

const names = (cs: { name: string }[]) => cs.map((c) => c.name);

describe("builtinCommands", () => {
  it("lists the builtins in the fixed order for both engines", () => {
    const order = ["compact", "clear", "memory", "model", "context", "cost", "focus", "help"];
    expect(names(builtinCommands("claude"))).toEqual(order);
    expect(names(builtinCommands("opencode"))).toEqual(order);
  });

  it("claude: everything is available, with the expected execution", () => {
    const by = Object.fromEntries(builtinCommands("claude").map((c) => [c.name, c]));
    expect(Object.values(by).every((c) => c.available && c.source === "builtin")).toBe(true);
    expect(by.compact?.execution).toBe("passthrough");
    expect(by.clear?.execution).toBe("server");
    expect(by.memory?.execution).toBe("client");
    expect(by.model?.execution).toBe("client");
    expect(by.context?.execution).toBe("passthrough");
    expect(by.cost?.execution).toBe("passthrough");
    expect(by.focus?.execution).toBe("client");
    expect(by.help?.execution).toBe("client");
  });

  it("opencode: /context, /cost and /compact are unavailable with a reason", () => {
    const by = Object.fromEntries(builtinCommands("opencode").map((c) => [c.name, c]));
    for (const n of ["context", "cost", "compact"]) {
      expect(by[n]?.available).toBe(false);
      expect(by[n]?.unavailableReason).toBeTruthy();
    }
    expect(by.clear?.available).toBe(true);
    expect(by.clear?.execution).toBe("server");
    for (const n of ["memory", "model", "focus", "help"]) {
      expect(by[n]?.available).toBe(true);
      expect(by[n]?.execution).toBe("client");
      expect(by[n]?.unavailableReason).toBeUndefined();
    }
  });
});

describe("customCommand", () => {
  const entry = { name: "a:b", description: "d", argumentHint: "[x]", source: "user" as const };
  it("is a passthrough on claude", () => {
    expect(customCommand("claude", entry)).toEqual({
      ...entry,
      execution: "passthrough",
      available: true,
    });
  });
  it("is unavailable on opencode", () => {
    const c = customCommand("opencode", entry);
    expect(c.available).toBe(false);
    expect(c.unavailableReason).toBeTruthy();
  });
});
