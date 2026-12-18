import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { Briefing } from "@zibby/contracts";
import { FilePreviewTestId, HighlightTextTestId, ZibbyBubbleTestId } from "@zibby/design-system";
import { renderWithProviders, screen, within } from "../../../test/render";
import { BriefingMessageCardTestId } from "./BriefingMessageCard";
import { ChatMessage, ChatMessageTestId, visibleToolEvents } from "./ChatMessage";
import { LOG_MODE_STORAGE_KEY } from "../../runs/useLogMode";
import { TargetIdentityTestId } from "./TargetIdentity";
import { ChatRunCardTestId } from "./ChatRunCard";

// Inline widget cards are unit-tested in features/zibby/widgets; here we only assert the wiring.
vi.mock("../../zibby/widgets/ChatWidgetCard", () => ({
  ChatWidgetCard: (p: { widget: { kind: string }; onPrompt?: (t: string) => void }) => (
    <button data-testid="widget-card" onClick={() => p.onPrompt?.("fix")} type="button">
      {p.widget.kind}
    </button>
  ),
}));

const calmBriefing: Briefing = {
  generatedAt: "2026-07-19T07:00:00.000Z",
  since: "2026-07-18T07:00:00.000Z",
  headline: "Nothing needs you.",
  nothingNeedsYou: true,
  needsYou: [],
  didForYou: [],
  watching: [],
  engagements: [],
  counts: { runsFinished: 0, runsFailed: 0, parked: 0, approvalsPending: 0, channelItemsNew: 0 },
};

// A tool event carrying `runRef` upgrades the flat row into `ChatRunCard` (Fáze
// 14.3) — that card is unit-tested on its own; here it's enough to stub its data
// source and assert ChatMessage picked the card over the flat row.
const { workflowRunMock } = vi.hoisted(() => ({
  workflowRunMock: vi.fn(() => ({ data: undefined as unknown })),
}));
vi.mock("../../workflows", () => ({ useWorkflowRunQuery: workflowRunMock }));

// The read-aloud button (Phase 120) is exercised at the mutation/player-hook
// boundary — mirrors `DepartmentDrawer.test.tsx`'s pattern of mocking a
// `mutations/use*Mutation` (and here, the sibling player hook) module rather
// than the ts-rest client underneath it.
const { synthesizeMock, audioPlaybackMock } = vi.hoisted(() => ({
  synthesizeMock: vi.fn(),
  audioPlaybackMock: vi.fn(),
}));
vi.mock("../mutations/useSynthesizeSpeechMutation", () => ({
  useSynthesizeSpeechMutation: synthesizeMock,
}));
vi.mock("../hooks/useAudioPlayback", () => ({
  useAudioPlayback: audioPlaybackMock,
}));

// The `/settings` voice pick (Phase 119c) — every read-aloud mount reads it too,
// so it's stubbed the same way as the two hooks above. Default `undefined` (no
// config loaded yet / `ttsVoice: null`) so the existing "no voice" assertions
// keep holding without every test having to opt in.
let systemConfigResult: { data?: { ttsVoice: string | null } } = { data: undefined };
vi.mock("../../system", () => ({ useSystemConfigQuery: () => systemConfigResult }));

// The sent-turn highlighter reads the agent/workflow/… catalogs; stub it with the
// real `mentionRanges` over a fixed catalog so the test stays query-free.
vi.mock("../../tasks/hooks/useMentionHighlighter", async () => {
  const { mentionRanges, ALL_TRIGGERS } =
    await import("../../tasks/components/CommandLine/mentionRanges");
  const known = [
    { trigger: "@" as const, name: "Builder", tone: "accent" as const },
    { trigger: "#" as const, name: "zibby", tone: "push" as const },
  ];
  return {
    useMentionHighlighter: () => (text: string) => mentionRanges(text, known, ALL_TRIGGERS),
  };
});

describe("ChatMessage", () => {
  beforeEach(() => {
    // Idle defaults — every test that renders an assistant, non-streaming
    // message with text mounts `ReadAloudButton`, which calls both hooks
    // whether or not the test is actually about read-aloud.
    synthesizeMock.mockReturnValue({ mutate: vi.fn(), isPending: false });
    audioPlaybackMock.mockReturnValue({ isPlaying: false, play: vi.fn(), stop: vi.fn() });
    systemConfigResult = { data: undefined };
  });

  it("renders a limit error as a warning notice with the local reset time", () => {
    const resetsAt = "2026-12-18T15:05:00.000Z";
    const time = new Intl.DateTimeFormat("cs", { hour: "2-digit", minute: "2-digit" }).format(
      new Date(resetsAt),
    );
    renderWithProviders(
      <ChatMessage limit={{ resetsAt }} role="assistant" text="Claude AI usage limit reached|1" />,
    );
    const notice = screen.getByTestId(ChatMessageTestId.LimitNotice);
    expect(notice).toHaveRole("alert");
    expect(notice).toHaveTextContent(
      `Narazili jsme na limit předplatného. Pokračovat půjde v ${time}.`,
    );
    expect(screen.queryByTestId(ChatMessageTestId.AssistantBubble)).not.toBeInTheDocument();
  });

  it("renders a limit error without a reset time as a notice without time", () => {
    renderWithProviders(<ChatMessage limit={{}} role="assistant" text="usage limit" />);
    expect(screen.getByTestId(ChatMessageTestId.LimitNotice)).toHaveTextContent(
      "Narazili jsme na limit předplatného. Pokračovat půjde po obnovení limitu.",
    );
  });

  it("renders a plain error line as today's assistant text", () => {
    renderWithProviders(<ChatMessage role="assistant" text="Něco se pokazilo." />);
    expect(screen.queryByTestId(ChatMessageTestId.LimitNotice)).not.toBeInTheDocument();
    expect(screen.getByTestId(ChatMessageTestId.AssistantBubble)).toHaveTextContent(
      "Něco se pokazilo.",
    );
  });

  it("renders a run-watch follow-up as a system notice, not an operator bubble", () => {
    renderWithProviders(
      <ChatMessage runWatch role="user" text="Běh r1 doběhl se stavem completed. Pokračuj: x" />,
    );
    const notice = screen.getByTestId(ChatMessageTestId.RunWatchNotice);
    expect(notice).toHaveTextContent("Běh r1 doběhl se stavem completed. Pokračuj: x");
    expect(notice).toHaveRole("note");
    expect(notice).toHaveAccessibleName();
    expect(screen.queryByTestId(ChatMessageTestId.UserBubble)).not.toBeInTheDocument();
  });

  it("renders a user turn in the user bubble", () => {
    renderWithProviders(<ChatMessage role="user" text="Ahoj ZIBBY" />);
    expect(screen.getByTestId(ChatMessageTestId.UserBubble)).toBeInTheDocument();
    expect(screen.getByTestId(ChatMessageTestId.Text)).toHaveTextContent("Ahoj ZIBBY");
  });

  it("highlights the mentions of a sent user turn like the composer did", () => {
    renderWithProviders(<ChatMessage role="user" text="ask @Builder about #zibby" />);
    const text = screen.getByTestId(ChatMessageTestId.Text);
    expect(text).toHaveTextContent("ask @Builder about #zibby");
    expect(screen.getByTestId(`${HighlightTextTestId.Mark}-4`)).toHaveTextContent("@Builder");
    expect(screen.getByTestId(`${HighlightTextTestId.Mark}-19`)).toHaveTextContent("#zibby");
  });

  it("marks nothing in a user turn without mentions", () => {
    renderWithProviders(<ChatMessage role="user" text="Ahoj ZIBBY" />);
    expect(screen.queryAllByTestId(new RegExp(`^${HighlightTextTestId.Mark}-`))).toHaveLength(0);
  });

  it("renders an assistant turn in the assistant bubble", () => {
    renderWithProviders(<ChatMessage role="assistant" text="Ahoj!" />);
    expect(screen.getByTestId(ChatMessageTestId.AssistantBubble)).toBeInTheDocument();
  });

  it("distinguishes assistant vs user turns: free text with no avatar vs a filled bubble", () => {
    renderWithProviders(<ChatMessage role="assistant" text="Ahoj!" />);
    // ZIBBY's reply is free text, no per-message orb avatar — no filled bubble, no author header.
    const assistant = screen.getByTestId(ChatMessageTestId.AssistantBubble);
    expect(assistant).toHaveAttribute("data-author", "zibby");
    expect(assistant.className).not.toContain("bg-panel-2");
    expect(within(assistant).queryByTestId(ZibbyBubbleTestId.Avatar)).not.toBeInTheDocument();
    expect(screen.queryByText("ZIBBY")).not.toBeInTheDocument();

    renderWithProviders(<ChatMessage role="user" text="Ahoj" />);
    const user = screen.getByTestId(ChatMessageTestId.UserBubble);
    expect(user).toHaveAttribute("data-author", "me");
    expect(within(user).getByTestId(ZibbyBubbleTestId.Content).className).toContain("bg-panel-2");
  });

  it("shows the streaming caret only while streaming", () => {
    const { rerender } = renderWithProviders(<ChatMessage streaming role="assistant" text="…" />);
    expect(screen.getByTestId(ZibbyBubbleTestId.Caret)).toBeInTheDocument();
    rerender(<ChatMessage role="assistant" text="done" />);
    expect(screen.queryByTestId(ZibbyBubbleTestId.Caret)).not.toBeInTheDocument();
  });

  describe("user meta line", () => {
    it("shows 'přepis · time' with a mic for a voice-originated turn", () => {
      renderWithProviders(<ChatMessage origin="voice" role="user" text="Ahoj" time="17:34" />);
      expect(screen.getByTestId(ChatMessageTestId.Meta)).toHaveTextContent("přepis · 17:34");
    });

    it("shows 'napsáno · time' for a typed turn", () => {
      renderWithProviders(<ChatMessage origin="typed" role="user" text="Ahoj" time="17:34" />);
      expect(screen.getByTestId(ChatMessageTestId.Meta)).toHaveTextContent("napsáno · 17:34");
    });

    it("shows just the time when the origin is unknown (a persisted turn)", () => {
      renderWithProviders(<ChatMessage role="user" text="Ahoj" time="17:34" />);
      expect(screen.getByTestId(ChatMessageTestId.Meta)).toHaveTextContent(/^17:34$/);
    });

    it("has no meta line without a time", () => {
      renderWithProviders(<ChatMessage role="user" text="Ahoj" />);
      expect(screen.queryByTestId(ChatMessageTestId.Meta)).not.toBeInTheDocument();
    });
  });

  it("trails a '…' on a reply Zibby was interrupted in", () => {
    const { rerender } = renderWithProviders(
      <ChatMessage interrupted role="assistant" text="Ahoj" />,
    );
    expect(screen.getByTestId(ChatMessageTestId.Interrupted)).toHaveTextContent("…");
    rerender(<ChatMessage role="assistant" text="Ahoj" />);
    expect(screen.queryByTestId(ChatMessageTestId.Interrupted)).not.toBeInTheDocument();
  });

  it("renders a tool dispatch announcement as a link to its href", () => {
    renderWithProviders(
      <ChatMessage
        role="assistant"
        text="Hotovo."
        toolEvents={[
          {
            name: "create_task",
            status: "ok",
            summary: "Spustil jsem úkol.",
            href: "/activity/runs",
          },
        ]}
      />,
    );
    const link = screen.getByTestId(ChatMessageTestId.ToolEventLink);
    expect(link).toHaveAttribute("href", "/activity/runs");
    expect(screen.getByTestId(ChatMessageTestId.ToolEvent)).toHaveTextContent("Spustil jsem úkol.");
  });

  it("upgrades a tool event with a known runRef into the live ChatRunCard (Fáze 14.3)", () => {
    workflowRunMock.mockReturnValue({
      data: {
        runId: "delivery_1",
        kind: "workflow",
        owner: "delivery",
        status: "running",
        pct: null,
        title: "",
        prompt: "",
        project: "",
        startedAt: new Date().toISOString(),
        logBase: null,
      },
    });
    renderWithProviders(
      <ChatMessage
        role="assistant"
        text="Hotovo."
        toolEvents={[
          {
            name: "create_task",
            status: "ok",
            summary: "Spustil jsem úkol — workflow Delivery.",
            href: "/activity/runs/delivery_1",
            target: { kind: "workflow", id: "delivery", name: "Delivery", glyph: "flow" },
            runRef: "delivery_1",
            taskId: "task-9",
          },
        ]}
      />,
    );
    // The flat row is gone — the card replaces it entirely (not a sibling).
    expect(screen.queryByTestId(ChatMessageTestId.ToolEvent)).not.toBeInTheDocument();
    expect(screen.getByTestId(ChatRunCardTestId.Root)).toHaveTextContent("Delivery");
    expect(screen.getByTestId(ChatRunCardTestId.Link)).toHaveAttribute(
      "href",
      "/activity/runs/delivery_1",
    );
  });

  it("keeps the flat row for a tool event without a runRef, even with a target", () => {
    renderWithProviders(
      <ChatMessage
        role="assistant"
        text="Hotovo."
        toolEvents={[
          {
            name: "create_task",
            status: "started",
            summary: "Spouštím workflow Delivery.",
            target: { kind: "workflow", id: "delivery", name: "Delivery", glyph: "flow" },
          },
        ]}
      />,
    );
    expect(screen.getByTestId(TargetIdentityTestId.Root)).toHaveTextContent("Delivery");
    expect(screen.queryByTestId(ChatRunCardTestId.Root)).not.toBeInTheDocument();
  });

  it("renders the orchestrator's own identity when the target is the orchestrator fallback", () => {
    renderWithProviders(
      <ChatMessage
        role="assistant"
        text="Hotovo."
        toolEvents={[
          {
            name: "create_task",
            status: "ok",
            target: { kind: "orchestrator", name: "Orchestrator", glyph: "compass" },
          },
        ]}
      />,
    );
    expect(screen.getByTestId(TargetIdentityTestId.Root)).toHaveTextContent("Orchestrator");
  });

  describe("D-020 — mentions + attachments on the user bubble", () => {
    it("renders a mention chip row when the turn addressed a unit", () => {
      renderWithProviders(
        <ChatMessage
          mentions={[{ kind: "agent", id: "builder", name: "Builder" }]}
          role="user"
          text="postav appku"
        />,
      );
      expect(screen.getByTestId(ChatMessageTestId.Mentions)).toHaveTextContent("Builder");
    });

    it("renders every mentioned unit's chip, in order", () => {
      renderWithProviders(
        <ChatMessage
          mentions={[
            { kind: "agent", id: "builder", name: "Builder" },
            { kind: "department", id: "dev", name: "Dev" },
          ]}
          role="user"
          text="rozděl to"
        />,
      );
      const row = screen.getByTestId(ChatMessageTestId.Mentions);
      expect(within(row).getByText("Builder")).toBeInTheDocument();
      expect(within(row).getByText("Dev")).toBeInTheDocument();
    });

    it("renders no mention row when the turn addressed nothing", () => {
      renderWithProviders(<ChatMessage role="user" text="ahoj" />);
      expect(screen.queryByTestId(ChatMessageTestId.Mentions)).not.toBeInTheDocument();
    });

    it("renders each attached file's name and size", () => {
      renderWithProviders(
        <ChatMessage
          attachments={[{ name: "notes.txt", size: 2048, mediaType: "text/plain" }]}
          role="user"
          text="zkontroluj přílohu"
        />,
      );
      const row = screen.getByTestId(ChatMessageTestId.Attachments);
      expect(within(row).getByTestId(FilePreviewTestId.Name)).toHaveTextContent("notes.txt");
      expect(within(row).getByTestId(FilePreviewTestId.Size)).toHaveTextContent("2 KB");
      // Read-only in the transcript — never a remove control.
      expect(within(row).queryByTestId(FilePreviewTestId.Remove)).not.toBeInTheDocument();
    });

    it("renders no attachment row when the turn attached nothing", () => {
      renderWithProviders(<ChatMessage role="user" text="ahoj" />);
      expect(screen.queryByTestId(ChatMessageTestId.Attachments)).not.toBeInTheDocument();
    });

    it("never renders mentions/attachments on an assistant turn", () => {
      renderWithProviders(
        <ChatMessage
          attachments={[{ name: "a.txt", size: 1 }]}
          mentions={[{ kind: "agent", id: "builder", name: "Builder" }]}
          role="assistant"
          text="Hotovo."
        />,
      );
      expect(screen.queryByTestId(ChatMessageTestId.Mentions)).not.toBeInTheDocument();
      expect(screen.queryByTestId(ChatMessageTestId.Attachments)).not.toBeInTheDocument();
    });
  });

  describe("briefing payload (F8a / O6)", () => {
    it("renders the BriefingMessageCard instead of the markdown bubble when briefing is present", () => {
      renderWithProviders(
        <ChatMessage briefing={calmBriefing} role="assistant" text={calmBriefing.headline} />,
      );
      expect(screen.getByTestId(BriefingMessageCardTestId.Root)).toBeInTheDocument();
      expect(screen.queryByTestId(ChatMessageTestId.AssistantBubble)).not.toBeInTheDocument();
    });

    it("falls through to the plain markdown bubble when briefing is absent", () => {
      renderWithProviders(<ChatMessage role="assistant" text="Ahoj!" />);
      expect(screen.getByTestId(ChatMessageTestId.AssistantBubble)).toBeInTheDocument();
      expect(screen.queryByTestId(BriefingMessageCardTestId.Root)).not.toBeInTheDocument();
    });

    it("hides the read-aloud control on a briefing turn (structured rows, not prose)", () => {
      renderWithProviders(
        <ChatMessage briefing={calmBriefing} role="assistant" text={calmBriefing.headline} />,
      );
      expect(screen.queryByTestId(ChatMessageTestId.ReadAloudButton)).not.toBeInTheDocument();
    });
  });

  it("renders a tool event without an href as plain text (no link)", () => {
    renderWithProviders(
      <ChatMessage
        streaming
        role="assistant"
        text="Pracuji…"
        toolEvents={[{ name: "search", status: "started" }]}
      />,
    );
    expect(screen.queryByTestId(ChatMessageTestId.ToolEventLink)).not.toBeInTheDocument();
    expect(screen.getByTestId(ChatMessageTestId.ToolEvent)).toHaveTextContent("search");
  });

  it("todo-3: while streaming only the latest plain tool call shows; dispatches stay", () => {
    renderWithProviders(
      <ChatMessage
        streaming
        role="assistant"
        text=""
        toolEvents={[
          { name: "Read", status: "ok" },
          { name: "create_task", status: "started", summary: "Spouštím úkol…" },
          { name: "Grep", status: "ok" },
          { name: "Bash", status: "ok" },
        ]}
      />,
    );
    const rows = screen.getAllByTestId(ChatMessageTestId.ToolEvent);
    expect(rows.map((r) => r.textContent)).toEqual(["create_taskSpouštím úkol…", "Bash"]);
  });

  it("todo-3: a settled turn drops its plain tool calls and keeps the dispatches", () => {
    renderWithProviders(
      <ChatMessage
        role="assistant"
        text="Hotovo."
        toolEvents={[
          { name: "Read", status: "ok" },
          { name: "create_task", status: "ok", summary: "Spustil jsem úkol.", href: "/x" },
          { name: "Bash", status: "ok" },
        ]}
      />,
    );
    const rows = screen.getAllByTestId(ChatMessageTestId.ToolEvent);
    expect(rows.map((r) => r.textContent)).toEqual(["create_taskSpustil jsem úkol."]);
  });

  describe("focus mode", () => {
    const plainTools = [
      { name: "Read", status: "ok" as const },
      { name: "create_task", status: "ok" as const, summary: "Spustil jsem úkol." },
      { name: "Bash", status: "ok" as const },
    ];
    beforeEach(() => localStorage.removeItem(LOG_MODE_STORAGE_KEY));

    it("focus (default): plain tool calls fold behind one '2 kroky' expander; dispatch stays", async () => {
      renderWithProviders(<ChatMessage role="assistant" text="Hotovo." toolEvents={plainTools} />);
      const rows = () =>
        screen.getAllByTestId(ChatMessageTestId.ToolEvent).map((r) => r.textContent);
      expect(rows()).toEqual(["create_taskSpustil jsem úkol."]);
      const fold = screen.getByRole("button", { name: /2 kroky/ });
      await userEvent.click(fold);
      expect(rows()).toEqual(["create_taskSpustil jsem úkol.", "Read", "Bash"]);
    });

    it("focus: every running call stays visible, not only the latest", () => {
      renderWithProviders(
        <ChatMessage
          streaming
          role="assistant"
          text=""
          toolEvents={[
            { name: "Read", status: "ok" },
            { name: "Agent", status: "started", callId: "a1" },
            { name: "Agent", status: "started", callId: "a2" },
          ]}
        />,
      );
      const rows = screen.getAllByTestId(ChatMessageTestId.ToolEvent);
      expect(rows.map((r) => r.textContent)).toEqual(["Agent", "Agent"]);
      expect(screen.getByRole("button", { name: /1 krok/ })).toBeInTheDocument();
    });

    it("focus: an errored tool call stays visible", () => {
      renderWithProviders(
        <ChatMessage
          role="assistant"
          text="Nevyšlo to."
          toolEvents={[
            { name: "Read", status: "ok" },
            { name: "Bash", status: "error" },
          ]}
        />,
      );
      const rows = screen.getAllByTestId(ChatMessageTestId.ToolEvent);
      expect(rows.map((r) => r.textContent)).toEqual(["Bash"]);
      expect(screen.getByRole("button", { name: /1 krok/ })).toBeInTheDocument();
    });

    it("full: every tool call is visible and there is no expander", () => {
      localStorage.setItem(LOG_MODE_STORAGE_KEY, "full");
      renderWithProviders(<ChatMessage role="assistant" text="Hotovo." toolEvents={plainTools} />);
      const rows = screen.getAllByTestId(ChatMessageTestId.ToolEvent);
      expect(rows.map((r) => r.textContent)).toEqual([
        "Read",
        "create_taskSpustil jsem úkol.",
        "Bash",
      ]);
      expect(screen.queryByRole("button", { name: /kroky/ })).not.toBeInTheDocument();
    });
  });

  it("thread v2: the tool rows of one reply sit in one ToolAxis, in order, the running one live", () => {
    renderWithProviders(
      <ChatMessage
        role="assistant"
        text="Hotovo."
        toolEvents={[
          { name: "create_task", status: "ok", summary: "První" },
          { name: "create_task", status: "started", summary: "Druhý" },
        ]}
      />,
    );
    const axis = screen.getByTestId(ZibbyBubbleTestId.ToolAxis);
    const rows = within(axis).getAllByTestId(ChatMessageTestId.ToolEvent);
    expect(rows.map((r) => r.textContent)).toEqual(["create_taskPrvní", "create_taskDruhý"]);
    expect(rows[0]).not.toHaveAttribute("data-live");
    expect(rows[1]).toHaveAttribute("data-live", "true");
  });

  it("thread v2: the live shimmer is only a motion-safe variant", () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    renderWithProviders(
      <ChatMessage
        streaming
        role="assistant"
        text=""
        toolEvents={[{ name: "search", status: "started" }]}
      />,
    );
    const row = screen.getByTestId(ChatMessageTestId.ToolEvent);
    expect(row).toHaveAttribute("data-live", "true");
    expect(row.innerHTML).toContain("motion-safe:animate-pulse");
    expect(row.innerHTML).not.toMatch(/(^|[\s"])animate-pulse/);
  });

  it("thread v2: a user turn is a right-aligned bubble with its meta line", () => {
    renderWithProviders(<ChatMessage origin="voice" role="user" text="Ahoj" time="17:34" />);
    expect(screen.getByTestId(ChatMessageTestId.UserBubble)).toHaveClass("self-end");
    expect(screen.getByTestId(ChatMessageTestId.Meta)).toHaveTextContent("17:34");
  });

  describe("read aloud (Phase 120)", () => {
    it("shows the button on a completed assistant message", () => {
      renderWithProviders(<ChatMessage role="assistant" text="Hotovo." />);
      expect(screen.getByTestId(ChatMessageTestId.ReadAloudButton)).toBeInTheDocument();
    });

    it("hides the button on a user turn", () => {
      renderWithProviders(<ChatMessage role="user" text="Ahoj" />);
      expect(screen.queryByTestId(ChatMessageTestId.ReadAloudButton)).not.toBeInTheDocument();
    });

    it("hides the button on the still-streaming assistant bubble", () => {
      renderWithProviders(<ChatMessage streaming role="assistant" text="Pí…" />);
      expect(screen.queryByTestId(ChatMessageTestId.ReadAloudButton)).not.toBeInTheDocument();
    });

    it("hides the button on an empty assistant turn (pure tool dispatch, no text)", () => {
      renderWithProviders(
        <ChatMessage
          role="assistant"
          text=""
          toolEvents={[{ name: "search", status: "started" }]}
        />,
      );
      expect(screen.queryByTestId(ChatMessageTestId.ReadAloudButton)).not.toBeInTheDocument();
    });

    it("synthesizes the message text on click and plays the result on success", async () => {
      const mutate = vi.fn(
        (_vars, opts?: { onSuccess?: (r: { body: { audioBase64: string } }) => void }) => {
          opts?.onSuccess?.({ body: { audioBase64: "d2F2ZQ==" } });
        },
      );
      const play = vi.fn();
      synthesizeMock.mockReturnValue({ mutate, isPending: false });
      audioPlaybackMock.mockReturnValue({ isPlaying: false, play, stop: vi.fn() });

      renderWithProviders(<ChatMessage role="assistant" text="Ahoj světe" />);
      await userEvent.click(screen.getByTestId(ChatMessageTestId.ReadAloudButton));

      expect(mutate).toHaveBeenCalledWith(
        { body: { text: "Ahoj světe" } },
        expect.objectContaining({ onSuccess: expect.any(Function) }),
      );
      expect(play).toHaveBeenCalledWith("d2F2ZQ==");
    });

    it("includes the configured /settings voice (Phase 119c) in the synthesize body", async () => {
      const mutate = vi.fn();
      synthesizeMock.mockReturnValue({ mutate, isPending: false });
      systemConfigResult = { data: { ttsVoice: "cs-jarvis" } };

      renderWithProviders(<ChatMessage role="assistant" text="Ahoj světe" />);
      await userEvent.click(screen.getByTestId(ChatMessageTestId.ReadAloudButton));

      expect(mutate).toHaveBeenCalledWith(
        { body: { text: "Ahoj světe", voice: "cs-jarvis" } },
        expect.objectContaining({ onSuccess: expect.any(Function) }),
      );
    });

    it("shows a loading state while synthesizing", () => {
      synthesizeMock.mockReturnValue({ mutate: vi.fn(), isPending: true });
      renderWithProviders(<ChatMessage role="assistant" text="Ahoj" />);
      expect(screen.getByTestId(ChatMessageTestId.ReadAloudButton)).toHaveAttribute(
        "aria-busy",
        "true",
      );
    });

    it("stops playback (without re-synthesizing) when clicked while playing", async () => {
      const mutate = vi.fn();
      const stop = vi.fn();
      synthesizeMock.mockReturnValue({ mutate, isPending: false });
      audioPlaybackMock.mockReturnValue({ isPlaying: true, play: vi.fn(), stop });

      renderWithProviders(<ChatMessage role="assistant" text="Ahoj" />);
      await userEvent.click(screen.getByTestId(ChatMessageTestId.ReadAloudButton));

      expect(stop).toHaveBeenCalledTimes(1);
      expect(mutate).not.toHaveBeenCalled();
    });
  });

  describe("inline widgets", () => {
    const events = [
      {
        name: "show_widget",
        status: "ok" as const,
        callId: "w-1",
        widget: { kind: "ci" as const },
      },
      {
        name: "show_widget",
        status: "ok" as const,
        callId: "w-2",
        widget: { kind: "runs" as const },
      },
    ];

    it("renders a card per widget event in order, not as a plain tool row", () => {
      renderWithProviders(<ChatMessage role="assistant" text="Hotovo" toolEvents={events} />);
      const cards = within(screen.getByTestId(ChatMessageTestId.Widgets)).getAllByTestId(
        "widget-card",
      );
      expect(cards.map((c) => c.textContent)).toEqual(["ci", "runs"]);
      expect(screen.queryByTestId(ChatMessageTestId.ToolEvent)).not.toBeInTheDocument();
    });

    it("threads onPrompt to the card", async () => {
      const onPrompt = vi.fn();
      renderWithProviders(
        <ChatMessage onPrompt={onPrompt} role="assistant" text="x" toolEvents={events} />,
      );
      await userEvent.click(screen.getAllByTestId("widget-card")[0] as HTMLElement);
      expect(onPrompt).toHaveBeenCalledWith("fix");
    });

    it("excludes widget events from visibleToolEvents", () => {
      expect(visibleToolEvents(events, true)).toEqual([]);
    });
  });
});

describe("ChatMessage dividers", () => {
  it.each([
    [{ kind: "engine-switch", engine: "opencode" }, "Přepnuto na opencode — nový kontext"],
    [{ kind: "clear" }, "Konverzace vyčištěna"],
    [{ kind: "compact" }, "Kontext zkomprimován"],
  ] as const)("renders %j as a separator, not a bubble", (divider, label) => {
    renderWithProviders(<ChatMessage divider={divider} role="assistant" text="" />);
    const separator = screen.getByRole("separator", { name: label });
    expect(separator).toBeInTheDocument();
    expect(screen.queryByTestId(ChatMessageTestId.Root)).not.toBeInTheDocument();
  });
});
