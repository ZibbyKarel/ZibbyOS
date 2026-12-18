import { useId } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import {
  Accordion,
  AccordionItem,
  Button,
  Container,
  HighlightText,
  Stack,
  StatusDot,
  ZibbyToolAxis,
  ZibbyToolRow,
} from "@zibby/design-system";
import type { DotTone } from "@zibby/design-system";
import type { ChatToolEvent } from "@zibby/contracts";
import { useLogMode } from "../../runs/useLogMode";
import { useSystemConfigQuery } from "../../system";
import { useMentionHighlighter } from "../../tasks/hooks/useMentionHighlighter";
import { ChatWidgetCard } from "../../zibby/widgets/ChatWidgetCard";
import { useAudioPlayback } from "../hooks/useAudioPlayback";
import { useSynthesizeSpeechMutation } from "../mutations/useSynthesizeSpeechMutation";
import { ChatRunCard } from "./ChatRunCard";
import { TargetIdentity } from "./TargetIdentity";

/**
 * The reusable CONTENT pieces of one transcript message (tool rows, widget cards,
 * the read-aloud action, the operator's highlighted text). `ChatMessage` assembles
 * them inside the Zibby bubble; the bubble is the only thing that differs per surface.
 */
export enum ChatMessageTestId {
  Root = "chat-message",
  Widgets = "chat-message-widgets",
  UserBubble = "chat-message-user",
  AssistantBubble = "chat-message-assistant",
  Text = "chat-message-text",
  ToolEvent = "chat-message-tool-event",
  ToolEventLink = "chat-message-tool-event-link",
  ReadAloudButton = "chat-message-read-aloud",
  CreateTaskButton = "chat-message-create-task",
  /** A transcript divider (engine switch / clear / compact). */
  Divider = "chat-message-divider",
  /** D-020 — the user bubble's `@mention` chip row. */
  Mentions = "chat-message-mentions",
  /** D-020 — the user bubble's attached-file row. */
  Attachments = "chat-message-attachments",
  /** The trailing "…" on a reply Zibby was interrupted while reading aloud. */
  Interrupted = "chat-message-interrupted",
  /** The user bubble's origin line ("přepis · 17:34" / "napsáno · 17:34"). */
  Meta = "chat-message-meta",
  /** The muted system notice for a server-started run-watch follow-up. */
  RunWatchNotice = "chat-message-run-watch-notice",
  /** todo-10 — the warning notice replacing a usage-limit error line. */
  LimitNotice = "chat-message-limit-notice",
}

/** "17:34" in the app locale; `undefined` for an unparsable timestamp. */
export function clockTime(at: string, locale: string): string | undefined {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return undefined;
  return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date);
}

/** Map a tool event status onto the DS StatusDot tone. */
function toolTone(status: ChatToolEvent["status"]): DotTone {
  if (status === "error") return "bad";
  if (status === "ok") return "ok";
  return "run";
}

/**
 * todo-3: the tool calls worth showing. A `create_task` dispatch is the turn's outcome and always
 * stays; every other call is just progress — while streaming only the latest one shows (proof
 * that something is happening), and a settled turn drops them all.
 */
export function visibleToolEvents(events: ChatToolEvent[], streaming: boolean): ChatToolEvent[] {
  const isDispatch = (e: ChatToolEvent) => e.name === "create_task";
  // A widget event renders as a card (see `ChatWidgetCards`), never as a plain tool row.
  const progress = events.filter((e) => !e.widget);
  const latest = streaming ? progress.filter((e) => !isDispatch(e)).at(-1) : undefined;
  return progress.filter((e) => isDispatch(e) || e === latest);
}

function ToolEventRow({ event }: { event: ChatToolEvent }) {
  // A dispatch that has produced a run (`runRef` known — the `ok` phase of the
  // two-phase create_task event, Fáze 14.2) renders the live run card instead of
  // the flat announcement row (Fáze 14.3, Rozhodnutí 5). The `started` phase has
  // no `runRef` yet, so it still renders the flat row below — the row upgrades to
  // a card in place the instant `useChatStream` merges in the matching `ok` event
  // (same callId), with no extra state needed here.
  if (event.runRef) {
    return <ChatRunCard runRef={event.runRef} target={event.target} />;
  }

  const body = (
    <Stack direction="col" gap="50">
      {event.target && <TargetIdentity targets={[event.target]} />}
      <ZibbyToolRow
        data-testid={ChatMessageTestId.ToolEvent}
        dot={<StatusDot pulse={event.status === "started"} tone={toolTone(event.status)} />}
        live={event.status === "started"}
        name={event.name}
        summary={event.summary && event.summary !== event.name ? event.summary : undefined}
      />
    </Stack>
  );

  if (!event.href) return body;
  return (
    <Link
      data-testid={ChatMessageTestId.ToolEventLink}
      href={event.href as Route}
      style={{ display: "block", textDecoration: "none" }}
    >
      {body}
    </Link>
  );
}

export interface ChatToolEventRowsProps {
  events: ChatToolEvent[];
  streaming: boolean;
}

/**
 * The tool rows of a message. Full log mode shows every call; focus mode (the default, see
 * {@link useLogMode}) shows the {@link visibleToolEvents} plus any failed call and folds the rest
 * behind one collapsed "N kroků" expander. Renders nothing when the message has no tool calls.
 */
export function ChatToolEventRows({ events, streaming }: ChatToolEventRowsProps) {
  const t = useTranslations("chat");
  const [mode] = useLogMode();
  const progress = events.filter((e) => !e.widget);
  const visible = new Set(visibleToolEvents(events, streaming));
  const focus = mode === "focus";
  // Running and failed calls always stay visible (like the subagent view); only settled ones fold.
  const shown = focus
    ? progress.filter((e) => visible.has(e) || e.status === "started" || e.status === "error")
    : progress;
  const hidden = focus ? progress.filter((e) => !shown.includes(e)) : [];
  if (progress.length === 0) return null;
  return (
    <>
      {shown.length > 0 && <ToolEventAxis events={shown} />}
      {hidden.length > 0 && (
        <Accordion>
          <AccordionItem summary={t("focusSteps", { count: hidden.length })}>
            <ToolEventAxis events={hidden} />
          </AccordionItem>
        </Accordion>
      )}
    </>
  );
}

function ToolEventAxis({ events }: { events: ChatToolEvent[] }) {
  return (
    <ZibbyToolAxis>
      {events.map((event, i) => (
        <ToolEventRow event={event} key={`${event.name}-${i}`} />
      ))}
    </ZibbyToolAxis>
  );
}

export interface ChatWidgetCardsProps {
  events: ChatToolEvent[];
  /** Lets a card send a follow-up message to Zibby on the operator's behalf. */
  onPrompt?: (text: string) => void;
}

/** The inline widget cards (`toolEvents[].widget`) of a message. Renders nothing when there are none. */
export function ChatWidgetCards({ events, onPrompt }: ChatWidgetCardsProps) {
  const widgetEvents = events.filter((e) => e.widget !== undefined);
  if (widgetEvents.length === 0) return null;
  return (
    <Stack data-testid={ChatMessageTestId.Widgets} direction="col" gap="100">
      {widgetEvents.map((event, i) =>
        event.widget ? (
          <ChatWidgetCard
            key={event.callId ?? `${event.name}-${i}`}
            onPrompt={onPrompt}
            widget={event.widget}
          />
        ) : null,
      )}
    </Stack>
  );
}

/**
 * Manual "read aloud" trigger for one completed assistant message (Phase 120).
 * `useId()` gives this mounted instance a stable player key so
 * {@link useAudioPlayback} knows whether IT is the one currently speaking (the
 * player is a module-level singleton — only one message speaks at a time).
 * Idle → `play`; synthesizing → the `Button`'s own spinner (`loading`,
 * suppresses clicks); speaking → `stop`, clicking stops it. A failed
 * synthesize call throws and is surfaced by the app-wide mutation-error toast
 * (`MutationCache.onError`) — nothing bespoke here.
 *
 * Sends the operator's `/settings` voice pick (`SystemConfig.ttsVoice`, Phase
 * 119c) when set; omitting the key when it's `null` (the common case) lets the
 * daemon use its own default rather than sending an explicit "default" id it
 * may not recognize.
 */
export function ChatReadAloudButton({ text }: { text: string }) {
  const t = useTranslations("chat");
  const key = useId();
  const { isPlaying, play, stop } = useAudioPlayback(key);
  const synthesize = useSynthesizeSpeechMutation();
  const { data: config } = useSystemConfigQuery();

  const handleClick = () => {
    if (isPlaying) {
      stop();
      return;
    }
    synthesize.mutate(
      { body: { text, ...(config?.ttsVoice ? { voice: config.ttsVoice } : {}) } },
      { onSuccess: (result) => play(result.body.audioBase64) },
    );
  };

  const label = t(isPlaying ? "readAloudStop" : "readAloud");

  return (
    <Button
      aria-label={label}
      data-testid={ChatMessageTestId.ReadAloudButton}
      icon={isPlaying ? "stop" : "play"}
      intent="ghost"
      loading={synthesize.isPending}
      onClick={handleClick}
      size="sm"
      title={label}
    />
  );
}

/** The operator's turn text, its `@`/`#`/`/` mentions highlighted. */
export function ChatUserText({ text }: { text: string }) {
  const highlight = useMentionHighlighter();
  return (
    <Container data-testid={ChatMessageTestId.Text}>
      <HighlightText highlights={highlight(text)} text={text} />
    </Container>
  );
}
