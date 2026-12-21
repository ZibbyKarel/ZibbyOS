import { describe, expect, it } from "vitest";
import { focusLiveFeed } from "./liveFocus";
import { type AgentBlock, type FeedItem, agentBody } from "./runDetailModel";

const text = (markdown: string): AgentBlock => ({ kind: "text", markdown });
const tools = (id: string): AgentBlock => ({
  kind: "tools",
  lines: [{ id, ts: "01", text: `● ${id}` }],
});
const agent = (phaseId: string, blocks: AgentBlock[], extra: Partial<FeedItem> = {}): FeedItem =>
  ({ kind: "agent", phaseId, who: phaseId, blocks, live: false, rounds: [], ...extra }) as FeedItem;
const you: FeedItem = {
  kind: "you",
  id: "m1",
  to: "coder",
  at: "2026-12-18T10:00:00Z",
  text: "hi",
  delivery: "delivered",
};

describe("focusLiveFeed", () => {
  it("hides gate lines of a real agent body, keeping the text", () => {
    const { blocks } = agentBody("c", "Final answer\n⛨ gate write x → allowed", false);
    const out = focusLiveFeed([agent("c", blocks)]);
    expect(out[0]).toMatchObject({
      kind: "agent",
      blocks: [{ kind: "text", markdown: "Final answer" }],
    });
    expect(out[1]).toMatchObject({ kind: "hidden", count: 1 });
  });

  it("keeps an agent's text blocks and puts its tool blocks in a hidden entry right after it", () => {
    const out = focusLiveFeed([agent("coder", [text("a"), tools("t1"), text("b")])]);
    expect(out).toEqual([
      agent("coder", [text("a"), text("b")]),
      {
        kind: "hidden",
        key: "h-coder",
        count: 1,
        items: [agent("coder", [tools("t1")], { live: false, rounds: [] })],
      },
    ]);
  });

  it("hides a raw (tool/gate) phase between two agents as one hidden step", () => {
    const gate = agent("gate", [tools("g1")], { raw: true });
    const out = focusLiveFeed([agent("a", [text("x")]), gate, agent("b", [text("y")])]);
    expect(out).toEqual([
      agent("a", [text("x")]),
      { kind: "hidden", key: "h-gate", count: 1, items: [gate] },
      agent("b", [text("y")]),
    ]);
  });

  it("collapses consecutive tool-only agents into a single hidden entry", () => {
    const out = focusLiveFeed([agent("a", [tools("t1")]), agent("b", [tools("t2")])]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "hidden", key: "h-a", count: 2 });
  });

  it("a dropped tool-only agent goes into the expander whole, earlier rounds included", () => {
    const rounds = [
      { n: 1, stageRunId: "s1", live: false, state: "done" as const },
      { n: 2, stageRunId: "s2", live: false, state: "done" as const },
    ];
    const multi = agent("a", [tools("t1")], { rounds });
    expect(focusLiveFeed([multi])).toEqual([
      { kind: "hidden", key: "h-a", count: 1, items: [multi] },
    ]);
  });

  it("keeps a live agent whose blocks are all tools, so its streaming indicator stays", () => {
    const out = focusLiveFeed([agent("a", [tools("t1")], { live: true })]);
    expect(out[0]).toEqual(agent("a", [], { live: true }));
    expect(out[1]).toMatchObject({ kind: "hidden", count: 1 });
  });

  it("keeps a live indicator for a running raw gate and hides its output", () => {
    const gate = agent("gate", [tools("g1")], { raw: true, live: true });
    expect(focusLiveFeed([gate])).toEqual([
      agent("gate", [], { raw: true, live: true }),
      { kind: "hidden", key: "h-gate", count: 1, items: [gate] },
    ]);
  });

  it("a you item between two hidden runs splits them into two hidden entries", () => {
    const out = focusLiveFeed([agent("a", [tools("t1")]), you, agent("b", [tools("t2")])]);
    expect(out.map((i) => i.kind)).toEqual(["hidden", "you", "hidden"]);
    expect(out[0]).toMatchObject({ key: "h-a", count: 1 });
    expect(out[2]).toMatchObject({ key: "h-b", count: 1 });
  });

  it("leaves you items and dividers untouched", () => {
    const divider: FeedItem = {
      kind: "divider",
      phaseId: "a",
      label: "01 A",
      stateKey: "done",
      meta: "",
      state: "done",
    };
    expect(focusLiveFeed([divider, you])).toEqual([divider, you]);
  });

  it("returns [] for an empty feed", () => {
    expect(focusLiveFeed([])).toEqual([]);
  });
});
