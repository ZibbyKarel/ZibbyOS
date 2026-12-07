import { describe, expect, it } from "vitest";
import {
  DeriveOrbStateInput,
  ORB_STATE_LABEL_KEYS,
  classifyTool,
  deriveOrbState,
  orbStateLabelKey,
} from "./orbState";

const idle: DeriveOrbStateInput = {
  phase: "open",
  listening: false,
  thinking: false,
  tools: [],
  streamingText: false,
  speaking: false,
  needsDecision: false,
  justDone: false,
  justErrored: false,
  paused: false,
  dragging: false,
};
const derive = (patch: Partial<DeriveOrbStateInput>) => deriveOrbState({ ...idle, ...patch });
const started = (name: string) => ({ name, status: "started" as const });
const ended = (name: string) => ({ name, status: "ok" as const });

describe("deriveOrbState", () => {
  it("is ready (IDLE) when open and nothing happens", () => expect(derive({})).toBe("ready"));

  it("thinks right after send, before any token or tool", () =>
    expect(derive({ thinking: true })).toBe("think"));

  it("closed sleeps, summoning/leaving wake", () => {
    expect(derive({ phase: "closed" })).toBe("sleep");
    expect(derive({ phase: "summoning" })).toBe("wake");
    expect(derive({ phase: "leaving" })).toBe("wake");
  });

  it("hands-free sequence: listen, think, speak, speak, ready", () => {
    expect(derive({ listening: true })).toBe("listen");
    expect(derive({ thinking: true })).toBe("think");
    expect(derive({ thinking: true, streamingText: true })).toBe("speak");
    expect(derive({ speaking: true })).toBe("speak");
    expect(derive({})).toBe("ready");
  });

  it("alternates work/search and speak inside one turn", () => {
    expect(derive({ thinking: true, tools: [started("create_task")] })).toBe("work");
    expect(derive({ thinking: true, tools: [ended("create_task")] })).toBe("think");
    expect(derive({ thinking: true, streamingText: true, tools: [ended("create_task")] })).toBe(
      "speak",
    );
    expect(derive({ thinking: true, streamingText: true, tools: [started("get_status")] })).toBe(
      "search",
    );
  });

  it("two parallel tools, one read one mutating, both started: work", () => {
    const tools = [started("get_status"), started("create_task")];
    expect(derive({ thinking: true, tools })).toBe("work");
    expect(derive({ thinking: true, tools: tools.reverse() })).toBe("work");
  });

  it("a finished mutating tool does not keep work while a read tool runs", () =>
    expect(derive({ thinking: true, tools: [ended("create_task"), started("get_status")] })).toBe(
      "search",
    ));

  it("leftover text of a finished turn is not speak", () =>
    expect(derive({ thinking: false, streamingText: false })).toBe("ready"));

  it("approval card pending + new turn in flight stays needs", () => {
    expect(derive({ needsDecision: true, thinking: true })).toBe("needs");
    expect(derive({ needsDecision: true, thinking: true, tools: [started("create_task")] })).toBe(
      "needs",
    );
  });

  it("dragging acts like listening", () => expect(derive({ dragging: true })).toBe("listen"));

  // Each row beats every row below it.
  const ladder: [string, Partial<DeriveOrbStateInput>, string][] = [
    ["error", { justErrored: true }, "error"],
    ["listen", { listening: true }, "listen"],
    ["needs", { needsDecision: true }, "needs"],
    ["in flight", { thinking: true, tools: [started("create_task")] }, "work"],
    ["speaking", { speaking: true }, "speak"],
    ["paused", { paused: true }, "paused"],
    ["done", { justDone: true }, "done"],
  ];
  it.each(ladder.map((_, i) => i))("rule %i beats all lower rules", (i) => {
    const row = ladder[i];
    if (!row) throw new Error("bad row");
    const lower = ladder.slice(i + 1).reduce((acc, r) => ({ ...acc, ...r[1] }), {});
    expect(derive({ ...lower, ...row[1] })).toBe(row[2]);
  });

  it("overlay phase wins over everything", () => {
    const loud = { listening: true, justErrored: true, speaking: true, paused: true };
    expect(derive({ phase: "closed", ...loud })).toBe("sleep");
    expect(derive({ phase: "summoning", ...loud })).toBe("wake");
  });

  it("classifies read tools as search and action tools as work", () => {
    for (const name of [
      "recall_memory",
      "get_status",
      "show_widget",
      "api_list_operations",
      "api_describe_operation",
      "slack_read_channel",
      "mcp__zibby__recall_memory",
    ])
      expect(derive({ thinking: true, tools: [started(name)] })).toBe("search");
    for (const name of ["create_task", "api_call", "open_folder", "mcp__zibby__create_task"])
      expect(derive({ thinking: true, tools: [started(name)] })).toBe("work");
    expect(classifyTool("something_unknown")).toBe("work");
  });

  it("has a label key for each of the 12 states", () => {
    expect(Object.keys(ORB_STATE_LABEL_KEYS)).toHaveLength(12);
    expect(orbStateLabelKey("listen")).toBe("status.listen");
  });
});
