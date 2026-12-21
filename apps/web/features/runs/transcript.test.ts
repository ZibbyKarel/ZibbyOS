import { describe, expect, it } from "vitest";
import {
  focusTranscript,
  groupTranscript,
  isDeniedGate,
  isPlainLog,
  parseTranscript,
  rawLogLines,
} from "./transcript";

/**
 * Golden fixtures lifted verbatim from real run logs under
 * `apps/api/data/{agents,workflows}/runs/` — drift insurance against the
 * server-side formatter (`claude-stream-format.ts`) and this client re-parser
 * diverging. Each block is a faithful excerpt of a captured transcript.
 */

// apps/api/data/agents/runs/orchestrator_1782227147310_19903.log — a greeting:
// system header, thinking, one agent text line, a dropped rate_limit, footer.
const ORCHESTRATOR = [
  "▶ claude-sonnet-4-6",
  '💭 The user is saying "hi, how are you?" in Czech. This is a casual greeting. …',
  "Ahoj! Jsem v pohodě, díky za optání. Připravený pomoci — co potřebuješ?",
  '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1782243600},"uuid":"32a7d49c","session_id":"04dddf30"}',
  "─── done in 5.2s",
].join("\n");

// apps/api/data/agents/runs/backend-developer_1782241877139_15332.log — a Glob
// tool call whose result is a multi-line `⎿` block (folded into one segment).
const TOOL_WITH_RESULT = [
  "● Glob /Users/zibby/Workspace/z.i.b.b.y/apps/api",
  "  ⎿ /Users/zibby/Workspace/z.i.b.b.y/apps/api/src/chat/chat-stream-parser.ts",
  "     /Users/zibby/Workspace/z.i.b.b.y/apps/api/src/chat/chat-events.service.ts",
  "     /Users/zibby/Workspace/z.i.b.b.y/apps/api/src/chat/chat-persona.ts",
].join("\n");

// Tail of backend-developer_…log — agent text containing a markdown `---` rule
// (three ASCII hyphens), then the real box-drawing `─── ` footer. The whole bet
// of "no fenced state machine" rides on these two not colliding.
const HR_THEN_FOOTER = [
  "The flow is clear. Here's the summary:",
  "",
  "---",
  "",
  "**`create_task` flow in the chat MCP:**",
  "",
  "1. **MCP call** → `ChatMcpController.handle()`",
  "─── done in 32.8s",
].join("\n");

// apps/api/data/workflows/runs/…koder_…log — a rate_limit JSON line sits BETWEEN
// the `● Read` tool call and its `⎿` result. Dropping it must not break folding.
const DROP_BETWEEN_TOOL_AND_RESULT = [
  "● Read /Users/zibby/Workspace/z.i.b.b.y/apps/api/data/.../plan.md",
  '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"},"uuid":"4790b47e"}',
  "  ⎿ 1\t# Plán — jednoduchá Hello World aplikace",
  "     2\t",
  "     3\t## Zadání",
].join("\n");

describe("parseTranscript", () => {
  it("classifies the scaffolding glyphs and strips them (result kept raw)", () => {
    const segs = parseTranscript(ORCHESTRATOR);

    expect(segs.map((s) => s.kind)).toEqual(["system", "thinking", "text", "footer"]);
    expect(segs[0]).toEqual({ kind: "system", text: "claude-sonnet-4-6" });
    expect(segs[1]).toMatchObject({ kind: "thinking" });
    expect((segs[1] as { text: string }).text).not.toMatch(/^💭/);
    expect(segs[2]).toEqual({
      kind: "text",
      markdown: "Ahoj! Jsem v pohodě, díky za optání. Připravený pomoci — co potřebuješ?",
    });
    expect(segs[3]).toEqual({ kind: "footer", text: "done in 5.2s" });
  });

  it("drops a rate_limit_event JSON line (operator noise)", () => {
    const segs = parseTranscript(ORCHESTRATOR);
    const raw = JSON.stringify(segs);
    expect(raw).not.toContain("rate_limit_event");
    expect(raw).not.toContain("rate_limit_info");
  });

  it("collapses a \\r progress-bar redraw to its final state as a raw row", () => {
    const segs = parseTranscript(
      "\r  0%|  | 0/4\r 50%|█  | 2/4\r100%|██| 4/4\r\nproduce: 6/6 approved\n",
    );
    expect(segs).toEqual([
      { kind: "result", text: "100%|██| 4/4" },
      { kind: "text", markdown: "produce: 6/6 approved" },
    ]);
  });

  it("groups a multi-line ⎿ result into a single result segment", () => {
    const segs = parseTranscript(TOOL_WITH_RESULT);

    expect(segs.map((s) => s.kind)).toEqual(["tool", "result"]);
    expect(segs[0]).toEqual({
      kind: "tool",
      text: "Glob /Users/zibby/Workspace/z.i.b.b.y/apps/api",
    });
    const result = segs[1] as { kind: "result"; text: string };
    expect(result.text).toContain("chat-stream-parser.ts");
    expect(result.text).toContain("chat-events.service.ts");
    expect(result.text).toContain("chat-persona.ts");
    // Raw — the ⎿ glyph and 5-space indentation are preserved (today's look).
    expect(result.text).toContain("⎿");
  });

  it("keeps a markdown `---` rule in text but classifies a box-drawing `─── ` as footer", () => {
    const segs = parseTranscript(HR_THEN_FOOTER);

    const text = segs.find((s) => s.kind === "text") as { markdown: string };
    expect(text.markdown).toContain("---");
    expect(text.markdown).toContain("**`create_task` flow in the chat MCP:**");
    // The list item and the hr live in ONE markdown source string.
    expect(text.markdown).toContain("1. **MCP call**");

    const last = segs[segs.length - 1];
    expect(last).toEqual({ kind: "footer", text: "done in 32.8s" });
  });

  it("drops a rate_limit line between a tool call and its result without breaking folding", () => {
    const segs = parseTranscript(DROP_BETWEEN_TOOL_AND_RESULT);

    expect(segs.map((s) => s.kind)).toEqual(["tool", "result"]);
    const result = segs[1] as { text: string };
    expect(result.text).toContain("# Plán");
    expect(result.text).toContain("## Zadání");
    expect(JSON.stringify(segs)).not.toContain("rate_limit_event");
  });

  it("keeps a ```json fence inside agent text (not dropped as noise)", () => {
    const text = [
      "Here is a config example:",
      "",
      "```json",
      '{ "model": "claude-opus-4-8", "stream": true }',
      "```",
    ].join("\n");

    const segs = parseTranscript(text);
    expect(segs).toHaveLength(1);
    const seg = segs[0] as { kind: "text"; markdown: string };
    expect(seg.kind).toBe("text");
    expect(seg.markdown).toContain("```json");
    expect(seg.markdown).toContain('"model": "claude-opus-4-8"');
  });

  it("keeps inline HTML / angle brackets in agent text", () => {
    const segs = parseTranscript("Wrap it in <Suspense> and a <div> for layout.");
    expect(segs).toEqual([
      { kind: "text", markdown: "Wrap it in <Suspense> and a <div> for layout." },
    ]);
  });

  it("returns no segments for empty input", () => {
    expect(parseTranscript("")).toEqual([]);
    expect(parseTranscript("\n\n")).toEqual([]);
  });
});

describe("groupTranscript", () => {
  it("folds a tool call and its immediate result into one toolCall group", () => {
    const groups = groupTranscript(parseTranscript(TOOL_WITH_RESULT));

    expect(groups).toHaveLength(1);
    const [group] = groups;
    expect(group).toMatchObject({
      kind: "toolCall",
      tool: "Glob /Users/zibby/Workspace/z.i.b.b.y/apps/api",
    });
    expect((group as { result?: string }).result).toContain("chat-stream-parser.ts");
  });

  it("folds a rate_limit-interrupted tool + result the same as an adjacent one", () => {
    const groups = groupTranscript(parseTranscript(DROP_BETWEEN_TOOL_AND_RESULT));

    // parseTranscript already drops the rate_limit line, so this is tool+result adjacent
    // by the time groupTranscript sees it.
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: "toolCall" });
    expect((groups[0] as { result?: string }).result).toContain("# Plán");
  });

  it("produces a toolCall with no result for a tool call with no output", () => {
    const groups = groupTranscript(parseTranscript("● Bash(pnpm test)"));

    expect(groups).toEqual([{ kind: "toolCall", tool: "Bash(pnpm test)" }]);
  });

  it("does not merge two consecutive tool calls with no result between them", () => {
    const groups = groupTranscript(parseTranscript(["● Bash(one)", "● Bash(two)"].join("\n")));

    expect(groups).toEqual([
      { kind: "toolCall", tool: "Bash(one)" },
      { kind: "toolCall", tool: "Bash(two)" },
    ]);
  });

  it("passes text/thinking/system/footer segments through unchanged", () => {
    const groups = groupTranscript(parseTranscript(ORCHESTRATOR));

    expect(groups.map((g) => g.kind)).toEqual(["system", "thinking", "text", "footer"]);
    expect(groups[0]).toEqual({ kind: "system", text: "claude-sonnet-4-6" });
  });

  it("passes a lone result (no preceding tool) through unchanged", () => {
    const groups = groupTranscript([{ kind: "result", text: "  ⎿ stray output" }]);

    expect(groups).toEqual([{ kind: "result", text: "  ⎿ stray output" }]);
  });

  it("returns an empty array for no segments", () => {
    expect(groupTranscript([])).toEqual([]);
  });
});

describe("parseTranscript — raw stage log", () => {
  it("renders a glyph-less log as one raw row without ANSI or pnpm progress noise", () => {
    const raw = [
      "verify: clean checkout of abc",
      "\u001b[32m✓\u001b[39m Lockfile ok",
      "Progress: resolved \u001b[96m1\u001b[39m, reused 0",
      "\u001b[32m+++++\u001b[39m",
      "---",
      "# not a heading",
    ].join("\n");
    expect(parseTranscript(raw)).toEqual([
      {
        kind: "result",
        text: "verify: clean checkout of abc\n✓ Lockfile ok\n---\n# not a heading",
      },
    ]);
  });
});

describe("rawLogLines", () => {
  it("keeps every line verbatim, final tqdm state, no blanks or ANSI", () => {
    expect(
      rawLogLines(
        "\u001b[32mok\u001b[0m\n\r  0%|  | 0/4\r100%|██| 4/4\n\n# Produce report\n  - [high] x\n",
      ),
    ).toEqual(["ok", "100%|██| 4/4", "# Produce report", "  - [high] x"]);
  });
});

describe("focusTranscript", () => {
  const focus = (text: string) => focusTranscript(groupTranscript(parseTranscript(text)));

  it("keeps system, tool headers, the last text and the footer; drops thinking and earlier text", () => {
    expect(
      focus(
        [
          "▶ claude-sonnet-4-6",
          "💭 let me think",
          "First I will look around.",
          "● Bash(ls)",
          "  ⎿ a.ts",
          "Done — all good.",
          "─── done in 1.0s",
        ].join("\n"),
      ),
    ).toEqual([
      { kind: "system", text: "claude-sonnet-4-6" },
      { kind: "hidden", count: 2 },
      { kind: "toolCall", tool: "Bash(ls)", result: "  ⎿ a.ts" },
      { kind: "text", markdown: "Done — all good." },
      { kind: "footer", text: "done in 1.0s" },
    ]);
  });

  it("keeps error and waiting lines, and splits an error out of a tool result", () => {
    expect(
      focus(
        [
          "💭 the build failed, retrying",
          "Still awaiting approval from the operator.",
          "● Bash(pnpm test)",
          "  ⎿ Error: boom",
          "Final answer.",
        ].join("\n"),
      ),
    ).toEqual([
      { kind: "thinking", text: "the build failed, retrying" },
      { kind: "text", markdown: "Still awaiting approval from the operator." },
      { kind: "toolCall", tool: "Bash(pnpm test)" },
      { kind: "result", text: "  ⎿ Error: boom" },
      { kind: "text", markdown: "Final answer." },
    ]);
  });

  it("still shows the tool headers of a log with no text", () => {
    expect(focus("● Bash(ls)\n● Read(a.ts)")).toEqual([
      { kind: "toolCall", tool: "Bash(ls)" },
      { kind: "toolCall", tool: "Read(a.ts)" },
    ]);
  });
});

describe("gate lines", () => {
  const FIXTURE =
    '⛨ gate shell gh run view 48274164011 --repo shoptet/cms4 --log-failed 2>&1 | grep -v -E "^\\s*$" | grep -i -E "fail|error|✘|FAIL|Exception|assert" | head -40 → allowed';

  it("parses a gate line into its own segment", () => {
    expect(parseTranscript("Done.\n⛨ gate read /a → allowed")).toEqual([
      { kind: "text", markdown: "Done." },
      { kind: "gate", text: "gate read /a → allowed" },
    ]);
  });

  it("does not break the tool/result fold", () => {
    const groups = groupTranscript(
      parseTranscript("● Shell$ ls\n⛨ gate shell ls → allowed\n  ⎿ out"),
    );
    expect(groups).toEqual([
      { kind: "toolCall", tool: "Shell$ ls", result: "  ⎿ out" },
      { kind: "gate", text: "gate shell ls → allowed" },
    ]);
  });

  it("focus hides allowed gates (even with error-ish words) and keeps denied", () => {
    const groups = groupTranscript(parseTranscript(`${FIXTURE}\n⛨ gate shell rm x → denied: nope`));
    const out = focusTranscript(groups);
    expect(out).toEqual([
      { kind: "hidden", count: 1 },
      { kind: "gate", text: "gate shell rm x → denied: nope" },
    ]);
  });

  it("isDeniedGate", () => {
    expect(isDeniedGate("gate shell rm x → denied: nope")).toBe(true);
    expect(isDeniedGate("gate read /a → allowed")).toBe(false);
  });

  it("a gate line counts as a glyph line", () => {
    expect(isPlainLog("● Read\n⛨ gate read /a → allowed")).toBe(false);
    expect(isPlainLog("⛨ gate read /a → allowed")).toBe(false);
  });
});
