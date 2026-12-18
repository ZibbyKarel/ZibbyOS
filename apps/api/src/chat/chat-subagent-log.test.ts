import { describe, expect, it } from "vitest";
import type { ChatSubagentLog } from "@zibby/contracts";
import { SUBAGENT_TEXT_CAP, appendSubagentEntry } from "./chat-subagent-log";

describe("appendSubagentEntry", () => {
  it("creates a log per parent call id, in arrival order, without mutating the input", () => {
    const empty: ChatSubagentLog[] = [];
    const one = appendSubagentEntry(empty, "a", { kind: "text", text: "hi" });
    const two = appendSubagentEntry(one, "b", {
      kind: "tool",
      name: "Bash",
      status: "started",
      summary: "echo",
    });
    expect(empty).toEqual([]);
    expect(one).toEqual([{ callId: "a", entries: [{ kind: "text", text: "hi" }] }]);
    expect(two.map((l) => l.callId)).toEqual(["a", "b"]);
  });

  it("merges consecutive text entries with a blank line, not across a tool entry", () => {
    let logs = appendSubagentEntry([], "a", { kind: "text", text: "one" });
    logs = appendSubagentEntry(logs, "a", { kind: "text", text: "two" });
    logs = appendSubagentEntry(logs, "a", { kind: "tool", name: "Bash", status: "ok" });
    logs = appendSubagentEntry(logs, "a", { kind: "text", text: "three" });
    expect(logs[0]?.entries).toEqual([
      { kind: "text", text: "one\n\ntwo" },
      { kind: "tool", name: "Bash", status: "ok" },
      { kind: "text", text: "three" },
    ]);
  });

  it("keeps a nested subagent's entries in its own (direct parent) log", () => {
    let logs = appendSubagentEntry([], "outer", { kind: "tool", name: "Agent", status: "started" });
    logs = appendSubagentEntry(logs, "inner", { kind: "text", text: "nested" });
    logs = appendSubagentEntry(logs, "outer", { kind: "text", text: "outer text" });
    expect(logs).toEqual([
      {
        callId: "outer",
        entries: [
          { kind: "tool", name: "Agent", status: "started" },
          { kind: "text", text: "outer text" },
        ],
      },
      { callId: "inner", entries: [{ kind: "text", text: "nested" }] },
    ]);
  });

  it("drops the oldest entries past the cap and marks the log truncated", () => {
    let logs: ChatSubagentLog[] = [];
    for (let i = 0; i < 5; i++) {
      logs = appendSubagentEntry(logs, "a", { kind: "tool", name: `t${i}`, status: "ok" }, 3);
    }
    expect(logs[0]?.truncated).toBe(true);
    expect(logs[0]?.entries.map((e) => (e.kind === "tool" ? e.name : ""))).toEqual([
      "t2",
      "t3",
      "t4",
    ]);
    const under = appendSubagentEntry([], "b", { kind: "text", text: "x" }, 3);
    expect(under[0]?.truncated).toBeUndefined();
  });
  it("keeps only the tail of a merged text entry past the text cap and marks it truncated", () => {
    let logs = appendSubagentEntry([], "a", { kind: "text", text: "x".repeat(SUBAGENT_TEXT_CAP) });
    expect(logs[0]?.truncated).toBeUndefined();
    logs = appendSubagentEntry(logs, "a", { kind: "text", text: "END" });
    const entry = logs[0]?.entries[0];
    expect(logs[0]?.entries).toHaveLength(1);
    expect(entry?.kind === "text" && entry.text.length).toBe(SUBAGENT_TEXT_CAP);
    expect(entry?.kind === "text" && entry.text.endsWith("x\n\nEND")).toBe(true);
    expect(logs[0]?.truncated).toBe(true);
  });
});
