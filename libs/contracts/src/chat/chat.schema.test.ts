import { describe, expect, it } from "vitest";
import type { Briefing } from "../briefing/briefing.schema";
import { TaskTargetSchema } from "../tasks/task.schema";
import {
  CHAT_MODELS,
  CHAT_WIDGET_KINDS,
  ChatAboutRefSchema,
  ChatCommandResultSchema,
  ChatCommandSchema,
  ChatConversationSummarySchema,
  ChatGateCheckBodySchema,
  ChatGateDecisionSchema,
  ChatMemoryFilesSchema,
  ChatMentionTargetSchema,
  ChatMessageSchema,
  ChatQueueSchema,
  ChatQueuedMessageSchema,
  ChatResumeQueueResultSchema,
  ChatSessionStateSchema,
  ChatSessionStatusSchema,
  ChatStopResultSchema,
  ChatSubagentEntrySchema,
  ChatToolEventSchema,
  ChatWidgetSchema,
  RenameChatConversationBodySchema,
  SendChatMessageBodySchema,
  SendChatMessageResultSchema,
} from "./chat.schema";

describe("ChatToolEventSchema subagent fields", () => {
  it("parses a subagent tool event with agent and model", () => {
    const event = {
      name: "subagent",
      status: "ok",
      callId: "c1",
      summary: "x",
      agent: "explore",
      model: "sonnet",
    };
    expect(ChatToolEventSchema.parse(event)).toEqual(event);
  });

  it("still parses a bare legacy subagent event", () => {
    const parsed = ChatToolEventSchema.parse({ name: "subagent", status: "ok" });
    expect(parsed.agent).toBeUndefined();
  });
});

describe("ChatToolEventSchema.name (T11 finding #7)", () => {
  const base = { name: "create_task", status: "ok" as const };

  it("accepts a well-formed tool event", () => {
    expect(ChatToolEventSchema.safeParse(base).success).toBe(true);
  });

  it("rejects an empty name", () => {
    expect(ChatToolEventSchema.safeParse({ ...base, name: "" }).success).toBe(false);
  });

  it("caps name at 256 chars: 256 passes, 257 rejects", () => {
    expect(ChatToolEventSchema.safeParse({ ...base, name: "x".repeat(256) }).success).toBe(true);
    expect(ChatToolEventSchema.safeParse({ ...base, name: "x".repeat(257) }).success).toBe(false);
  });
});

describe("ChatMessageSchema backward compatibility (F8a — the `briefing` field)", () => {
  // Lines copied verbatim from real, on-disk transcripts under
  // `.zibby/data/chat/*.jsonl` (files are the source of truth) — persisted before
  // the `briefing` field existed. A schema change that fails to parse one of
  // these is data loss, not a styling regression, so this is asserted against the
  // actual bytes rather than a hand-built fixture that could drift from reality.
  const realPlainLine =
    '{"id":"msg_1783429909030_28191c","role":"user","text":"ahoj","at":"2026-07-07T13:11:49.029Z"}';
  const realAssistantLine =
    '{"id":"msg_1783429915455_cc47aa","role":"assistant","text":"Ahoj! Jak se dnes máš? Co pro tebe můžu udělat?","at":"2026-07-07T13:11:49.031Z"}';
  const realToolEventLine =
    '{"id":"msg_1783361336923_4a34df","role":"assistant","text":"Hotovo, pane — poslal jsem to do práce. Hello World pro Test Projekt teď jede přes Delivery workflow (běh `delivery_1783361331762`). Výstupy jako obvykle projdou schvalovací branou, takže se na to mrkněte v běhech, až bude hotovo.","at":"2026-07-06T18:08:26.710Z","toolEvents":[{"name":"create_task","status":"ok","callId":"toolu_01AjeamiYhSG6HHQxzD3waDH","summary":"Spustil jsem úkol — workflow Delivery.","href":"/runs?run=delivery_1783361331762","target":{"kind":"workflow","id":"delivery","name":"Delivery","glyph":"flow"},"runRef":"delivery_1783361331762","taskId":"task_1783361322706_1b5101"}]}';

  it("parses a limit error line (todo-10) and rejects an unknown error kind", () => {
    const line = { id: "err-1", role: "assistant", text: "limit", at: "2026-12-18T10:00:00.000Z" };
    expect(
      ChatMessageSchema.parse({
        ...line,
        errorKind: "limit",
        resetsAt: "2026-12-18T15:00:00.000Z",
      }),
    ).toMatchObject({ errorKind: "limit", resetsAt: "2026-12-18T15:00:00.000Z" });
    expect(ChatMessageSchema.safeParse({ ...line, errorKind: "other" }).success).toBe(false);
  });

  it("still parses a real pre-existing user turn (no toolEvents, no briefing)", () => {
    const parsed = ChatMessageSchema.safeParse(JSON.parse(realPlainLine));
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.briefing).toBeUndefined();
  });

  it("still parses a real pre-existing assistant turn (no toolEvents, no briefing)", () => {
    const parsed = ChatMessageSchema.safeParse(JSON.parse(realAssistantLine));
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.briefing).toBeUndefined();
  });

  it("still parses a real pre-existing create_task toolEvents turn unchanged", () => {
    const parsed = ChatMessageSchema.safeParse(JSON.parse(realToolEventLine));
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.briefing).toBeUndefined();
    expect(parsed.data.toolEvents).toHaveLength(1);
    expect(parsed.data.toolEvents?.[0]).toMatchObject({ name: "create_task", status: "ok" });
  });

  it("accepts a new-shape message carrying a briefing payload", () => {
    const briefing: Briefing = {
      generatedAt: "2026-07-19T07:00:00.000Z",
      since: "2026-07-18T07:00:00.000Z",
      headline: "Nothing needs you.",
      nothingNeedsYou: true,
      needsYou: [],
      didForYou: [],
      watching: [],
      engagements: [],
      counts: {
        runsFinished: 0,
        runsFailed: 0,
        parked: 0,
        approvalsPending: 0,
        channelItemsNew: 0,
      },
    };
    const parsed = ChatMessageSchema.safeParse({
      id: "msg_1",
      role: "assistant",
      text: briefing.headline,
      at: briefing.generatedAt,
      briefing,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.briefing?.headline).toBe("Nothing needs you.");
  });
});

describe("SendChatMessageBodySchema.teamId (Task 8 — tag a team on a chat turn)", () => {
  it("carries teamId alongside an explicit target", () => {
    const body = SendChatMessageBodySchema.parse({
      text: "co víme o partner portálu?",
      teamId: "devrel",
    });
    expect(body.teamId).toBe("devrel");
  });

  it("stays valid with no teamId (back-compatible)", () => {
    const body = SendChatMessageBodySchema.parse({ text: "ahoj" });
    expect(body.teamId).toBeUndefined();
  });

  it("rejects a teamId that isn't a valid filename-safe id — proves it's TeamIdSchema, not a bare string", () => {
    const parsed = SendChatMessageBodySchema.safeParse({ text: "x", teamId: "not/a/valid/id" });
    expect(parsed.success).toBe(false);
  });

  it("does not add a team variant to TaskTarget", () => {
    expect(TaskTargetSchema.safeParse({ kind: "team", id: "devrel" }).success).toBe(false);
  });
});

describe("D-020 — chat mentions + attachments", () => {
  const agent = { kind: "agent" as const, id: "builder", name: "Builder" };
  const department = { kind: "department" as const, id: "dev", name: "Dev" };
  const workflow = { kind: "workflow" as const, id: "delivery", name: "Delivery" };

  describe("ChatMentionTargetSchema", () => {
    it.each([agent, department, workflow])("accepts a %s mention", (target) => {
      expect(ChatMentionTargetSchema.safeParse(target).success).toBe(true);
    });

    it("rejects a loop/chain/orchestrator mention — explicit-only kinds stay out of chat", () => {
      expect(
        ChatMentionTargetSchema.safeParse({ kind: "loop", id: "g1", name: "Loop" }).success,
      ).toBe(false);
      expect(
        ChatMentionTargetSchema.safeParse({ kind: "chain", id: "c1", name: "Chain" }).success,
      ).toBe(false);
      expect(
        ChatMentionTargetSchema.safeParse({ kind: "orchestrator", name: "Orchestrator" }).success,
      ).toBe(false);
    });
  });

  describe("SendChatMessageBodySchema.mentions/attachmentSetId", () => {
    it("accepts 0–8 mentions", () => {
      const eight = Array.from({ length: 8 }, (_, i) => ({ ...agent, id: `a${i}` }));
      expect(SendChatMessageBodySchema.safeParse({ text: "x", mentions: [] }).success).toBe(true);
      expect(SendChatMessageBodySchema.safeParse({ text: "x", mentions: eight }).success).toBe(
        true,
      );
    });

    it("rejects a 9th mention", () => {
      const nine = Array.from({ length: 9 }, (_, i) => ({ ...agent, id: `a${i}` }));
      expect(SendChatMessageBodySchema.safeParse({ text: "x", mentions: nine }).success).toBe(
        false,
      );
    });

    it("still accepts the legacy single target with no mentions field", () => {
      const parsed = SendChatMessageBodySchema.safeParse({ text: "x", target: agent });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.mentions).toBeUndefined();
    });

    it("carries an attachmentSetId alongside mentions", () => {
      const parsed = SendChatMessageBodySchema.safeParse({
        text: "x",
        mentions: [agent],
        attachmentSetId: "set_1",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.attachmentSetId).toBe("set_1");
    });
  });

  describe("ChatMessageSchema.mentions/attachments/attachmentSetId", () => {
    it("still parses an old-shaped message with none of the three fields", () => {
      const parsed = ChatMessageSchema.safeParse({
        id: "msg_1",
        role: "user",
        text: "ahoj",
        at: "2026-09-27T10:00:00.000Z",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.mentions).toBeUndefined();
        expect(parsed.data.attachments).toBeUndefined();
        expect(parsed.data.attachmentSetId).toBeUndefined();
      }
    });

    it("parses a new-shaped user turn carrying mentions + resolved attachments + the set id", () => {
      const parsed = ChatMessageSchema.safeParse({
        id: "msg_2",
        role: "user",
        text: "spusť to",
        at: "2026-09-27T10:00:00.000Z",
        mentions: [agent, department],
        attachments: [{ name: "a.txt", size: 12, mediaType: "text/plain" }],
        attachmentSetId: "set_9",
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.mentions).toHaveLength(2);
        expect(parsed.data.attachments?.[0]?.name).toBe("a.txt");
        expect(parsed.data.attachmentSetId).toBe("set_9");
      }
    });
  });
});

describe("SendChatMessageBodySchema — # and / tags (TODO 13)", () => {
  it("accepts skillIds, projectId and companyId", () => {
    const parsed = SendChatMessageBodySchema.parse({
      text: "hi",
      skillIds: ["plan-orchestrate"],
      projectId: "shoptet",
      companyId: "acme",
      teamId: "devrel",
    });
    expect(parsed).toMatchObject({
      skillIds: ["plan-orchestrate"],
      projectId: "shoptet",
      companyId: "acme",
    });
  });
  it.each(["skillIds", "projectId", "companyId"])("rejects an unsafe %s", (key) => {
    expect(
      SendChatMessageBodySchema.safeParse({
        text: "hi",
        [key]: key === "skillIds" ? ["../etc"] : "../etc",
      }).success,
    ).toBe(false);
  });
});

describe("ChatAbout (todo-29)", () => {
  const about = {
    kind: "pr",
    id: "https://github.com/o/r/pull/1",
    label: "PR #1 · Fix",
    details: "x",
  };

  it("accepts and keeps `about` on the send body", () => {
    expect(SendChatMessageBodySchema.parse({ text: "hi", about }).about).toEqual(about);
  });

  it.each([
    ["kind uppercase", { kind: "PR" }],
    ["kind empty", { kind: "" }],
    ["kind too long", { kind: "a".repeat(33) }],
    ["label too long", { label: "x".repeat(201) }],
    ["details too long", { details: "x".repeat(24_001) }],
    ["newline in id", { id: "a\nkind: x" }],
    ["newline in label", { label: "a\r\nb" }],
    ["newline in href", { href: "http://x\nb" }],
  ])("rejects %s", (_name, override) => {
    expect(
      SendChatMessageBodySchema.safeParse({ text: "hi", about: { ...about, ...override } }).success,
    ).toBe(false);
  });

  it("parses a user message with an about ref, and an old line without one", () => {
    const base = { id: "m", role: "user", text: "t", at: "2026-10-27T00:00:00Z" };
    expect(
      ChatMessageSchema.parse({ ...base, about: { kind: "pr", id: "1", label: "L" } }).about,
    ).toEqual({ kind: "pr", id: "1", label: "L" });
    expect(ChatMessageSchema.parse(base)).not.toHaveProperty("about");
  });

  it("ChatAboutRefSchema strips details", () => {
    expect(
      ChatAboutRefSchema.parse({ kind: "pr", id: "1", label: "L", details: "x" }),
    ).not.toHaveProperty("details");
  });
});

describe("ChatModel (todo-30)", () => {
  it("lists the CLI aliases", () => {
    expect([...CHAT_MODELS]).toEqual(["haiku", "sonnet", "opus", "fable"]);
  });
  it("accepts a model on send and rejects an unknown one", () => {
    expect(SendChatMessageBodySchema.parse({ text: "hi", model: "fable" }).model).toBe("fable");
    expect(SendChatMessageBodySchema.safeParse({ text: "hi", model: "gpt-4" }).success).toBe(false);
  });
  it("parses an assistant line with and without model", () => {
    const base = { id: "m1", role: "assistant", text: "x", at: "2026-07-07T13:11:49.031Z" };
    expect(ChatMessageSchema.parse({ ...base, model: "opus" }).model).toBe("opus");
    expect(ChatMessageSchema.parse(base).model).toBeUndefined();
  });
});

describe("ChatWidgetSchema", () => {
  it("accepts an approval widget and rejects an empty id", () => {
    expect(ChatWidgetSchema.safeParse({ kind: "approval", approvalId: "appr_1" }).success).toBe(
      true,
    );
    expect(ChatWidgetSchema.safeParse({ kind: "approval", approvalId: "" }).success).toBe(false);
  });

  it("accepts a pr-replies proposal and rejects an empty draft", () => {
    const base = {
      kind: "pr-replies",
      repo: "o/r",
      number: 7,
      url: "https://github.com/o/r/pull/7",
    };
    expect(
      ChatWidgetSchema.safeParse({
        ...base,
        replies: [
          { threadId: "PRRT_x1", body: "Thanks!" },
          { threadId: "PRRT_x2", resolve: true },
        ],
      }).success,
    ).toBe(true);
    expect(
      ChatWidgetSchema.safeParse({ ...base, replies: [{ threadId: "PRRT_x1" }] }).success,
    ).toBe(false);
    expect(ChatWidgetSchema.safeParse({ ...base, replies: [] }).success).toBe(false);
  });

  it("accepts a list widget with a project filter", () => {
    expect(ChatWidgetSchema.parse({ kind: "prs", projectId: "cms4", limit: 5 })).toEqual({
      kind: "prs",
      projectId: "cms4",
      limit: 5,
    });
  });

  it("requires runRef for a run widget", () => {
    expect(ChatWidgetSchema.safeParse({ kind: "run" }).success).toBe(false);
    expect(ChatWidgetSchema.safeParse({ kind: "run", runRef: "r-1" }).success).toBe(true);
  });

  it("accepts a canvas widget and rejects a bad id, version 0 or missing title", () => {
    const canvas = { kind: "canvas", id: "a1b2c3d4e5", version: 1, title: "Orbit" };
    expect(ChatWidgetSchema.parse(canvas)).toEqual(canvas);
    expect(ChatWidgetSchema.safeParse({ ...canvas, id: "BAD" }).success).toBe(false);
    expect(ChatWidgetSchema.safeParse({ ...canvas, version: 0 }).success).toBe(false);
    expect(ChatWidgetSchema.safeParse({ kind: "canvas", id: canvas.id, version: 1 }).success).toBe(
      false,
    );
  });

  it("accepts a downloads widget with and without a batch", () => {
    expect(ChatWidgetSchema.safeParse({ kind: "downloads" }).success).toBe(true);
    expect(ChatWidgetSchema.safeParse({ kind: "downloads", batchId: "dl_1_ab" }).success).toBe(
      true,
    );
    expect(ChatWidgetSchema.safeParse({ kind: "downloads", batchId: "../x" }).success).toBe(false);
  });

  it("rejects an unknown kind and an oversized limit", () => {
    expect(ChatWidgetSchema.safeParse({ kind: "budget" }).success).toBe(false);
    expect(ChatWidgetSchema.safeParse({ kind: "runs", limit: 99 }).success).toBe(false);
  });

  it("rides on a tool event", () => {
    const event = { name: "show_widget", status: "ok", callId: "w-1", widget: { kind: "ci" } };
    expect(ChatToolEventSchema.parse(event)).toEqual(event);
  });
});

describe("conversation management schemas", () => {
  it("trims the rename title and enforces 1-120 single-line", () => {
    expect(RenameChatConversationBodySchema.parse({ title: "  Ahoj  " })).toEqual({
      title: "Ahoj",
    });
    for (const title of ["", "   ", "a\nb", "x".repeat(121)]) {
      expect(RenameChatConversationBodySchema.safeParse({ title }).success).toBe(false);
    }
    expect(RenameChatConversationBodySchema.safeParse({ title: "x".repeat(120) }).success).toBe(
      true,
    );
  });

  it("summary carries an optional snippet", () => {
    const base = { conversationId: "c", title: "t", messageCount: 1, updatedAt: "x" };
    expect(ChatConversationSummarySchema.parse(base)).toEqual(base);
    expect(ChatConversationSummarySchema.parse({ ...base, snippet: "s" }).snippet).toBe("s");
  });
});

describe("chat gate schemas", () => {
  const ok = {
    tool: "shell",
    input: { command: "ls" },
    hash: "a".repeat(64),
    intents: [{ action: "overwrite" }],
  };
  it("accepts a check body and rejects a bad hash", () => {
    expect(ChatGateCheckBodySchema.safeParse(ok).success).toBe(true);
    expect(ChatGateCheckBodySchema.safeParse({ ...ok, hash: "xyz" }).success).toBe(false);
    expect(ChatGateCheckBodySchema.safeParse({ ...ok, hash: "A".repeat(64) }).success).toBe(false);
  });
  it("requires at least one intent", () => {
    expect(ChatGateCheckBodySchema.safeParse({ ...ok, intents: [] }).success).toBe(false);
  });
  it("takes an optional non-empty cwd", () => {
    expect(ChatGateCheckBodySchema.safeParse({ ...ok, cwd: "/repo/sub" }).success).toBe(true);
    expect(ChatGateCheckBodySchema.safeParse({ ...ok, cwd: "" }).success).toBe(false);
  });
  it("parses the three decisions", () => {
    expect(ChatGateDecisionSchema.safeParse({ decision: "allow" }).success).toBe(true);
    expect(ChatGateDecisionSchema.safeParse({ decision: "deny", reason: "x" }).success).toBe(true);
    expect(ChatGateDecisionSchema.safeParse({ decision: "pending", approvalId: "a" }).success).toBe(
      true,
    );
    expect(ChatGateDecisionSchema.safeParse({ decision: "pending" }).success).toBe(false);
  });
});

describe("file / page widgets", () => {
  it("accepts a file widget and rejects a malformed fileId", () => {
    const ok = { kind: "file", fileId: "0123456789abcdef", path: "/Users/x/a.md" };
    expect(ChatWidgetSchema.safeParse(ok).success).toBe(true);
    expect(ChatWidgetSchema.safeParse({ ...ok, fileId: "XYZ" }).success).toBe(false);
  });

  it("accepts a folder widget, never via show_widget's kind list", () => {
    expect(ChatWidgetSchema.safeParse({ kind: "folder", path: "/Users/x/proj" }).success).toBe(
      true,
    );
    expect(ChatWidgetSchema.safeParse({ kind: "folder", path: "" }).success).toBe(false);
    expect((CHAT_WIDGET_KINDS as readonly string[]).includes("folder")).toBe(false);
  });

  it("accepts internal page paths", () => {
    for (const path of ["/knowledge/brain", "/governance/autonomy?x=1"]) {
      expect(ChatWidgetSchema.safeParse({ kind: "page", path }).success).toBe(true);
    }
  });

  it("rejects non-internal page paths", () => {
    for (const path of [
      "//evil.com",
      "/\\evil.com",
      "https://x.com",
      "javascript:alert(1)",
      "knowledge/brain",
      "/a b",
    ]) {
      expect(ChatWidgetSchema.safeParse({ kind: "page", path }).success, path).toBe(false);
    }
  });
});

describe("ChatStopResultSchema", () => {
  it("parses both outcomes and an old transcript line still parses", () => {
    expect(ChatStopResultSchema.parse({ conversationId: "c1", stopped: true }).stopped).toBe(true);
    expect(ChatStopResultSchema.safeParse({ conversationId: "c1" }).success).toBe(false);
    expect(
      ChatMessageSchema.safeParse({ id: "m", role: "assistant", text: "x", at: "2026-01-01" })
        .success,
    ).toBe(true);
  });
});

describe("chat queue schemas", () => {
  it("SendChatMessageResult accepts queued + queuePosition and still parses the old shape", () => {
    expect(
      SendChatMessageResultSchema.safeParse({ conversationId: "c", turnId: "t" }).success,
    ).toBe(true);
    expect(
      SendChatMessageResultSchema.parse({
        conversationId: "c",
        turnId: "t",
        queued: true,
        queuePosition: 1,
      }),
    ).toMatchObject({ queued: true, queuePosition: 1 });
    expect(
      SendChatMessageResultSchema.safeParse({
        conversationId: "c",
        turnId: "t",
        queuePosition: 1.5,
      }).success,
    ).toBe(false);
  });

  it("ChatQueuedMessage carries an optional profile; ChatQueue needs held", () => {
    expect(ChatQueuedMessageSchema.safeParse({ turnId: "t", text: "x", at: "now" }).success).toBe(
      true,
    );
    expect(
      ChatQueuedMessageSchema.safeParse({ turnId: "t", text: "x", at: "now", profile: "remote" })
        .success,
    ).toBe(true);
    expect(ChatQueueSchema.safeParse({ queue: [] }).success).toBe(false);
    expect(ChatQueueSchema.safeParse({ queue: [], held: true }).success).toBe(true);
  });

  it("the body never accepts a profile", () => {
    expect(
      SendChatMessageBodySchema.parse({ text: "x", profile: "interactive" }),
    ).not.toHaveProperty("profile");
  });

  it("ChatResumeQueueResult is { conversationId, resumed }", () => {
    expect(
      ChatResumeQueueResultSchema.safeParse({ conversationId: "c", resumed: false }).success,
    ).toBe(true);
  });
});

describe("chat session status", () => {
  it("ChatSessionStatus is running | waiting | done | error", () => {
    for (const v of ["running", "waiting", "done", "error"]) {
      expect(ChatSessionStatusSchema.safeParse(v).success).toBe(true);
    }
    expect(ChatSessionStatusSchema.safeParse("stopped").success).toBe(false);
  });

  it("ChatSessionState needs queuedCount and queueHeld, the rest is optional", () => {
    const base = { conversationId: "c", status: "done", queuedCount: 0, queueHeld: false };
    expect(ChatSessionStateSchema.safeParse(base).success).toBe(true);
    expect(
      ChatSessionStateSchema.safeParse({
        ...base,
        status: "running",
        runningSince: "2026-12-05T10:00:00.000Z",
        lastOutcome: "stopped",
      }).success,
    ).toBe(true);
    expect(ChatSessionStateSchema.safeParse({ conversationId: "c", status: "done" }).success).toBe(
      false,
    );
    expect(ChatSessionStateSchema.safeParse({ ...base, lastOutcome: "nope" }).success).toBe(false);
  });

  it("ChatConversationSummary gains optional status, runningSince, queuedCount", () => {
    const base = { conversationId: "c", title: "t", messageCount: 1, updatedAt: "now" };
    expect(ChatConversationSummarySchema.safeParse(base).success).toBe(true);
    expect(
      ChatConversationSummarySchema.safeParse({
        ...base,
        status: "waiting",
        runningSince: "x",
        queuedCount: 2,
      }).success,
    ).toBe(true);
  });
});

describe("ChatMessageSchema.divider", () => {
  const base = { id: "d1", role: "assistant", text: "", at: "2026-12-05T10:00:00.000Z" };

  it("an old message line without divider still parses", () => {
    const parsed = ChatMessageSchema.parse({ ...base, text: "Ahoj" });
    expect(parsed).not.toHaveProperty("divider");
  });

  it.each([{ kind: "clear" }, { kind: "compact" }, { kind: "engine-switch", engine: "opencode" }])(
    "a %o divider round-trips",
    (divider) => {
      const line = JSON.stringify({ ...base, divider });
      expect(ChatMessageSchema.parse(JSON.parse(line)).divider).toEqual(divider);
    },
  );

  it("rejects an unknown divider kind", () => {
    expect(ChatMessageSchema.safeParse({ ...base, divider: { kind: "nope" } }).success).toBe(false);
  });
});

describe("slash command shapes", () => {
  it("parses a command with and without the optional fields", () => {
    const base = {
      name: "compact",
      description: "Summarise",
      source: "builtin",
      execution: "passthrough",
      available: true,
    };
    expect(ChatCommandSchema.parse(base)).toEqual(base);
    const full = { ...base, argumentHint: "[focus]", available: false, unavailableReason: "no" };
    expect(ChatCommandSchema.parse(full)).toEqual(full);
  });

  it("rejects an unknown source or execution", () => {
    const base = { name: "x", description: "", available: true };
    expect(
      ChatCommandSchema.safeParse({ ...base, source: "plugin", execution: "client" }).success,
    ).toBe(false);
    expect(
      ChatCommandSchema.safeParse({ ...base, source: "user", execution: "magic" }).success,
    ).toBe(false);
  });

  it("parses a command result", () => {
    expect(ChatCommandResultSchema.parse({ kind: "done" })).toEqual({ kind: "done" });
    expect(ChatCommandResultSchema.parse({ kind: "done", message: "ok" }).message).toBe("ok");
    expect(ChatCommandResultSchema.safeParse({ kind: "nope" }).success).toBe(false);
  });

  it("parses memory files", () => {
    const body = { files: [{ fileId: "f1", path: "/a/CLAUDE.md", title: "CLAUDE.md" }] };
    expect(ChatMemoryFilesSchema.parse(body)).toEqual(body);
    expect(ChatMemoryFilesSchema.safeParse({ files: [{ fileId: "f1" }] }).success).toBe(false);
  });
});

describe("ChatMessageSchema origin (todo-4)", () => {
  const base = { id: "m1", role: "user", text: "x", at: "2026-12-07T00:00:00.000Z" };
  it("parses with and without origin; rejects unknown origin", () => {
    expect(ChatMessageSchema.safeParse(base).success).toBe(true);
    expect(ChatMessageSchema.parse({ ...base, origin: "run-watch" }).origin).toBe("run-watch");
    expect(ChatMessageSchema.safeParse({ ...base, origin: "x" }).success).toBe(false);
  });
});

describe("ChatMessageSchema subagentLogs (todo-8)", () => {
  const base = { id: "m1", role: "assistant", text: "x", at: "2026-12-18T00:00:00.000Z" };
  it("parses old lines without subagentLogs and lines with them", () => {
    expect(ChatMessageSchema.parse(base).subagentLogs).toBeUndefined();
    const subagentLogs = [
      {
        callId: "toolu_1",
        truncated: true,
        entries: [
          { kind: "text", text: "done" },
          { kind: "tool", name: "Bash", status: "started", summary: "echo hi" },
          { kind: "tool", name: "Bash", status: "ok" },
        ],
      },
    ];
    expect(ChatMessageSchema.parse({ ...base, subagentLogs }).subagentLogs).toEqual(subagentLogs);
  });
  it("rejects an unknown entry kind or tool status", () => {
    expect(ChatSubagentEntrySchema.safeParse({ kind: "img", text: "x" }).success).toBe(false);
    expect(
      ChatSubagentEntrySchema.safeParse({ kind: "tool", name: "Bash", status: "done" }).success,
    ).toBe(false);
  });
});
