"use client";

import type {
  ChatMessage,
  ChatQueuedMessage,
  ChatSubagentEntry,
  ChatToolEvent,
} from "@zibby/contracts";
import {
  Accordion,
  AccordionItem,
  Button,
  Card,
  Container,
  Markdown,
  Row,
  Stack,
  StatusDot,
  ToggleField,
  Typography,
  ZibbyBubble,
  ZibbySessionBreadcrumb,
  ZibbyThreadEmpty,
  ZibbyToolAxis,
  ZibbyToolRow,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import type { ChatMessageOrigin } from "../../chat/components/ChatMessage";
import { ChatTranscript } from "../../chat/components/ChatTranscript";
import { useLogMode } from "../../runs/useLogMode";
import { subagentSteps } from "../sessionArtifacts";

export enum ZibbyThreadTestId {
  Empty = "zibby-thread-empty",
  FocusToggle = "zibby-thread-focus-toggle",
  Pending = "zibby-thread-pending",
  PendingRemove = "zibby-thread-pending-remove",
  PendingSend = "zibby-thread-pending-send",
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
  /** Messages waiting behind the running turn, shown as pending bubbles at the end. */
  queued?: ChatQueuedMessage[];
  /** The queue is held (after a stop / error): the first pending bubble offers Send. */
  queueHeld?: boolean;
  onRemoveQueued?: (turnId: string) => void;
  onResumeQueue?: () => void;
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
  queued = [],
  queueHeld = false,
  onRemoveQueued = () => undefined,
  onResumeQueue = () => undefined,
}: ZibbyThreadProps) {
  const t = useTranslations("zibby");
  const pending = (
    <PendingMessages
      held={queueHeld}
      onRemove={onRemoveQueued}
      onResume={onResumeQueue}
      queued={queued}
    />
  );
  if (subagent) {
    return (
      <Stack direction="col">
        <ZibbySessionBreadcrumb
          backLabel={t("thread.subagentBack")}
          current={subagent.label}
          onBack={onLeaveSubagent}
        />
        <FocusBar />
        <SubagentLog entries={subagent.entries} />
        <Stack align="center" direction="col">
          <Container maxWidth="720px" padding={["0", "400", "350", "400"]} width="100%">
            {pending}
          </Container>
        </Stack>
      </Stack>
    );
  }
  if (messages.length === 0 && queued.length === 0 && !streaming && !thinking) {
    return (
      <ZibbyThreadEmpty data-testid={ZibbyThreadTestId.Empty}>{t("thread.empty")}</ZibbyThreadEmpty>
    );
  }
  // Mock `.thread`: 720 px column, 22 32 30 padding (nearest spacing tokens 24 32 28).
  return (
    <Stack align="center" direction="col">
      <FocusBar />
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
        {pending}
      </Container>
    </Stack>
  );
}

/**
 * Messages sent while a turn runs, waiting in the server's queue: the operator's own bubble with a
 * dashed border, a "waiting" label and a remove action. When the queue is held, the first one
 * offers Send (resumes the queue). Once the server starts one, the chat dock moves it into
 * `messages` as a normal bubble.
 */
function PendingMessages({
  queued,
  held,
  onRemove,
  onResume,
}: {
  queued: ChatQueuedMessage[];
  held: boolean;
  onRemove: (turnId: string) => void;
  onResume: () => void;
}) {
  const t = useTranslations("zibby.thread");
  if (queued.length === 0) return null;
  return (
    <Container padding={["175", "0", "0", "0"]}>
      <Stack align="end" direction="col" gap="175">
        {queued.map((entry, index) => {
          const first = held && index === 0;
          return (
            <ZibbyBubble
              pending
              author="me"
              data-testid={ZibbyThreadTestId.Pending}
              key={entry.turnId}
              meta={
                <>
                  {first ? t("pendingHeld") : t("pending")}
                  {first ? (
                    <Button
                      aria-label={t("pendingSend")}
                      data-testid={ZibbyThreadTestId.PendingSend}
                      icon="play"
                      intent="ghost"
                      onClick={onResume}
                      size="sm"
                    />
                  ) : null}
                  <Button
                    aria-label={t("pendingRemove")}
                    data-testid={ZibbyThreadTestId.PendingRemove}
                    icon="x"
                    intent="ghost"
                    onClick={() => onRemove(entry.turnId)}
                    size="sm"
                  />
                </>
              }
            >
              {entry.text}
            </ZibbyBubble>
          );
        })}
      </Stack>
    </Container>
  );
}

/**
 * The focus / full log switch (the shared {@link useLogMode}, also flipped by `/focus`). In flow
 * and sticky, so it keeps the visible top-right of the scrolling thread; clicks pass through the
 * empty part of its row.
 */
function FocusBar() {
  const t = useTranslations("runs.live");
  const [mode, setMode] = useLogMode();
  return (
    <Container pointerEvents="none" position="sticky" top="0" width="100%" zIndex={1}>
      <Row align="center" justify="end">
        <Card background="surface" radius="lg">
          <Container padding={["50", "150", "50", "150"]} pointerEvents="auto">
            <ToggleField
              checked={mode === "focus"}
              data-testid={ZibbyThreadTestId.FocusToggle}
              label={t("focusMode")}
              labelCase="normal"
              onChange={(on) => setMode(on ? "focus" : "full")}
              size="sm"
            />
          </Container>
        </Card>
      </Row>
    </Container>
  );
}

/**
 * One subagent's own steps (compact tool rows, a result settling its call) and output (markdown).
 * In focus mode each run of settled steps folds behind one expander; running and failed steps
 * stay. Messaging a single subagent is not possible (one CLI process per turn), so the composer
 * stays on the main session and says so.
 */
function SubagentLog({ entries }: { entries: ChatSubagentEntry[] }) {
  const t = useTranslations("zibby.thread");
  const tc = useTranslations("chat");
  const [mode] = useLogMode();
  return (
    <Stack align="center" direction="col">
      <Container maxWidth="720px" padding={["300", "400", "350", "400"]} width="100%">
        <Stack direction="col" gap="175">
          {segments(subagentSteps(entries)).map((seg, i) => {
            if (seg.kind === "text") return <Markdown key={i} source={seg.text} variant="prose" />;
            const shown = mode === "focus" ? seg.tools.filter((e) => e.status !== "ok") : seg.tools;
            const hidden = seg.tools.filter((e) => !shown.includes(e));
            return (
              <Stack direction="col" gap="75" key={i}>
                {shown.length > 0 && <SubagentToolAxis tools={shown} />}
                {hidden.length > 0 && (
                  <Accordion>
                    <AccordionItem summary={tc("focusSteps", { count: hidden.length })}>
                      <SubagentToolAxis tools={hidden} />
                    </AccordionItem>
                  </Accordion>
                )}
              </Stack>
            );
          })}
          <Typography mono size="xs" type="note" variant="tertiary">
            {t("subagentHint")}
          </Typography>
        </Stack>
      </Container>
    </Stack>
  );
}

function SubagentToolAxis({ tools }: { tools: ToolEntry[] }) {
  return (
    <ZibbyToolAxis>
      {tools.map((e, j) => (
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
