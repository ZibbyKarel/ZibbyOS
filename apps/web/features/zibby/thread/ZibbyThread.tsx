"use client";

import type { ChatMessage, ChatSubagentEntry, ChatToolEvent } from "@zibby/contracts";
import {
  Container,
  Markdown,
  Stack,
  StatusDot,
  Typography,
  ZibbySessionBreadcrumb,
  ZibbyThreadEmpty,
  ZibbyToolAxis,
  ZibbyToolRow,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { ChatMessageOrigin } from "../../chat/components/ChatMessage";
import { ChatTranscript } from "../../chat/components/ChatTranscript";
import { subagentSteps } from "../sessionArtifacts";

export enum ZibbyThreadTestId {
  Empty = "zibby-thread-empty",
}

export interface ZibbyThreadProps {
  messages: ChatMessage[];
  /** Live assistant text of the in-flight turn. */
  liveText: string;
  liveToolEvents: ChatToolEvent[];
  streaming: boolean;
  /** A turn is in flight (send → terminal done/error). */
  thinking: boolean;
  onCreateTask: (messageId: string) => void;
  creatingTaskFor: string | undefined;
  /** A widget card sends a follow-up message to Zibby. */
  onPrompt: (text: string) => void;
  /** Voice / typed origin of the user turns sent in this session, by message id. */
  origins: Readonly<Record<string, ChatMessageOrigin>>;
  /** The reply Zibby was interrupted in while reading it aloud. */
  interruptedId: string | null;
  /** An open Claude subagent: its log replaces the main thread. */
  subagent?: { label: string; entries: ChatSubagentEntry[] } | null;
  /** The "up" control: back to the main thread. */
  onLeaveSubagent?: () => void;
}

/**
 * The overlay's conversation: {@link ChatTranscript} (markdown replies, tool rows, the living run
 * card, widget cards, the briefing card, mentions/attachments on the user's bubble, read-aloud,
 * CREATE TASK, thinking dots and the live streaming turn) in the Zibby bubble look — or, for a
 * conversation with nothing in it yet, the design's empty hint.
 */
export function ZibbyThread({
  messages,
  liveText,
  liveToolEvents,
  streaming,
  thinking,
  onCreateTask,
  creatingTaskFor,
  onPrompt,
  origins,
  interruptedId,
  subagent,
  onLeaveSubagent = () => undefined,
}: ZibbyThreadProps) {
  const t = useTranslations("zibby");
  if (subagent) {
    return (
      <SubagentLog entries={subagent.entries} label={subagent.label} onBack={onLeaveSubagent} />
    );
  }
  if (messages.length === 0 && !streaming && !thinking) {
    return (
      <ZibbyThreadEmpty data-testid={ZibbyThreadTestId.Empty}>{t("thread.empty")}</ZibbyThreadEmpty>
    );
  }
  // Mock `.thread`: 720 px column, 22 32 30 padding (nearest spacing tokens 24 32 28).
  return (
    <Stack align="center" direction="col">
      <Container maxWidth="720px" padding={["300", "400", "350", "400"]} width="100%">
        <ChatTranscript
          creatingTaskFor={creatingTaskFor}
          interruptedId={interruptedId}
          liveText={liveText}
          liveToolEvents={liveToolEvents}
          messages={messages}
          onCreateTask={onCreateTask}
          onPrompt={onPrompt}
          origins={origins}
          streaming={streaming}
          thinking={thinking}
        />
      </Container>
    </Stack>
  );
}

/**
 * One subagent's own steps (compact tool rows, a result settling its call) and output (markdown),
 * under the "up" breadcrumb. Messaging a single subagent is not possible (one CLI process per
 * turn), so the composer stays on the main session and says so.
 */
function SubagentLog({
  label,
  entries,
  onBack,
}: {
  label: string;
  entries: ChatSubagentEntry[];
  onBack: () => void;
}) {
  const t = useTranslations("zibby.thread");
  return (
    <Stack direction="col">
      <ZibbySessionBreadcrumb backLabel={t("subagentBack")} current={label} onBack={onBack} />
      <Stack align="center" direction="col">
        <Container maxWidth="720px" padding={["300", "400", "350", "400"]} width="100%">
          <Stack direction="col" gap="175">
            {segments(subagentSteps(entries)).map((seg, i) =>
              seg.kind === "text" ? (
                <Markdown key={i} source={seg.text} variant="prose" />
              ) : (
                <ZibbyToolAxis key={i}>
                  {seg.tools.map((e, j) => (
                    <ZibbyToolRow
                      dot={
                        <StatusDot
                          pulse={e.status === "started"}
                          tone={e.status === "error" ? "bad" : e.status === "ok" ? "ok" : "run"}
                        />
                      }
                      key={j}
                      live={e.status === "started"}
                      name={e.name}
                      summary={e.summary}
                    />
                  ))}
                </ZibbyToolAxis>
              ),
            )}
            <Typography mono size="xs" type="note" variant="tertiary">
              {t("subagentHint")}
            </Typography>
          </Stack>
        </Container>
      </Stack>
    </Stack>
  );
}

type ToolEntry = Extract<ChatSubagentEntry, { kind: "tool" }>;

/** Consecutive tool steps hang on one axis, like the tool calls of one reply. */
function segments(
  steps: ChatSubagentEntry[],
): ({ kind: "text"; text: string } | { kind: "tools"; tools: ToolEntry[] })[] {
  const out: ({ kind: "text"; text: string } | { kind: "tools"; tools: ToolEntry[] })[] = [];
  for (const e of steps) {
    const last = out.at(-1);
    if (e.kind === "text") out.push(e);
    else if (last?.kind === "tools") last.tools.push(e);
    else out.push({ kind: "tools", tools: [e] });
  }
  return out;
}
