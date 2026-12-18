import type { ChatCommand } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { orderSlashRows, parseSlashInput, routeSlash } from "./slashCommands";

const cmd = (over: Partial<ChatCommand> & Pick<ChatCommand, "name">): ChatCommand => ({
  description: "",
  source: "builtin",
  execution: "passthrough",
  available: true,
  ...over,
});

const COMMANDS: ChatCommand[] = [
  cmd({ name: "compact" }),
  cmd({ name: "clear", execution: "server" }),
  cmd({ name: "model", execution: "client" }),
  cmd({ name: "focus", execution: "client" }),
  cmd({ name: "context", available: false, unavailableReason: "Only on claude" }),
  cmd({ name: "review:pr", source: "user" }),
];

describe("parseSlashInput", () => {
  it("parses a leading /name with and without args", () => {
    expect(parseSlashInput("/compact focus on api")).toEqual({
      name: "compact",
      args: "focus on api",
    });
    expect(parseSlashInput("/model")).toEqual({ name: "model", args: "" });
    expect(parseSlashInput("/review:pr 12")).toEqual({ name: "review:pr", args: "12" });
  });

  it("does not treat paths, comments, URLs or mid-text slashes as commands", () => {
    expect(parseSlashInput("/Users/me/file")).toBeNull();
    expect(parseSlashInput("//comment")).toBeNull();
    expect(parseSlashInput("https://example.com/a")).toBeNull();
    expect(parseSlashInput("look at /compact")).toBeNull();
    expect(parseSlashInput("/")).toBeNull();
    expect(parseSlashInput("/1abc")).toBeNull();
    expect(parseSlashInput("")).toBeNull();
  });
});

describe("routeSlash", () => {
  it("sends a known available passthrough command unchanged", () => {
    expect(routeSlash("/compact focus on api", COMMANDS)).toEqual({
      route: "send",
      command: COMMANDS[0],
      args: "focus on api",
    });
    expect(routeSlash("/review:pr 12", COMMANDS).route).toBe("send");
  });

  it("routes server and client commands", () => {
    expect(routeSlash("/clear", COMMANDS)).toMatchObject({ route: "server", args: "" });
    expect(routeSlash("/model opus", COMMANDS)).toMatchObject({ route: "client", args: "opus" });
    expect(routeSlash("/focus", COMMANDS)).toMatchObject({
      route: "client",
      command: { name: "focus" },
    });
  });

  it("blocks a known command that is unavailable on the engine", () => {
    expect(routeSlash("/context", COMMANDS)).toMatchObject({
      route: "blocked",
      command: { name: "context", unavailableReason: "Only on claude" },
    });
  });

  it("sends an unknown /xyz, a skill name, a path and plain text as-is", () => {
    expect(routeSlash("/tdd write it", COMMANDS)).toEqual({ route: "send" });
    expect(routeSlash("/Users/me/file", COMMANDS)).toEqual({ route: "send" });
    expect(routeSlash("hello", COMMANDS)).toEqual({ route: "send" });
  });
});

describe("orderSlashRows", () => {
  it("lists commands before skills and drops a skill shadowed by a command", () => {
    const rows = orderSlashRows(
      [{ name: "compact" }, { name: "help" }],
      [{ name: "tdd" }, { name: "compact" }],
    );
    expect(rows.map((r) => r.name)).toEqual(["compact", "help", "tdd"]);
  });
});
