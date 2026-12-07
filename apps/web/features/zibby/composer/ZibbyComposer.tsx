"use client";

import {
  CHAT_MODELS,
  type ChatCommand,
  type ChatModel,
  type ChatQueuedMessage,
  type TaskTarget,
} from "@zibby/contracts";
import {
  Button,
  Container,
  Dropdown,
  Stack,
  ZibbyComposerBar,
  ZibbyPttButton,
  ZibbyQueue,
  ZibbyQueueRow,
  ZibbySendButton,
  ZibbyStopButton,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { type ReactNode, type Ref, useState } from "react";
import { useTierLabel } from "../../ai-providers";
import {
  CommandLine,
  type CommandLineHandle,
  type ScopeKind,
} from "../../tasks/components/CommandLine/CommandLine";
import type { TaskAttachmentSet } from "../../tasks/components/TaskAttachments";
import type { ZibbyVoiceMode } from "../voice/useZibbyVoice";

export enum ZibbyComposerTestId {
  Send = "zibby-composer-send",
  ModelPicker = "zibby-composer-model",
  Ptt = "zibby-composer-ptt",
  QueueStrip = "zibby-composer-queue-strip",
  QueueItem = "zibby-composer-queue-item",
  QueueRemove = "zibby-composer-queue-remove",
  QueueSend = "zibby-composer-queue-send",
  Stop = "zibby-composer-stop",
}

/** Composer auto-grows up to this many lines, then scrolls. */
const COMPOSER_MAX_ROWS = 6;

/** `#` offers every scope kind the chat send body carries. */
const CHAT_SCOPE_KINDS: readonly ScopeKind[] = ["project", "team", "company"];

export interface ZibbyComposerProps {
  /** Phone layout: the big round push-to-talk button. */
  compact: boolean;
  mode: ZibbyVoiceMode;
  /** The microphone is live. */
  listening: boolean;
  /** 0–1 live mic level (drives the PTT waveform). */
  level: number;
  /** Mode-aware talk start / end (`ZibbyVoice.pressTalk` / `releaseTalk`). */
  onPressTalk: () => void;
  onReleaseTalk: () => void;
  /** A turn is in flight — shows Stop. Sending stays live: the server queues the message. */
  thinking: boolean;
  /** The `/` commands listed before the skills. */
  commands: ChatCommand[];
  /** Messages waiting behind the running turn, and whether the queue is held. */
  queued: ChatQueuedMessage[];
  queueHeld: boolean;
  onStop: () => void;
  onRemoveQueued: (turnId: string) => void;
  onResumeQueue: () => void;
  model: ChatModel;
  onModelChange: (model: ChatModel) => void;
  onSend: (text: string, mentions?: TaskTarget[], attachments?: TaskAttachmentSet) => void;
  onScopeChange: (kind: ScopeKind, id: string | undefined) => void;
  onSkillChange: (skillId: string | undefined) => void;
  /** Text to append to the draft once (a voice utterance that could not be sent right away). */
  injectedText?: string;
  onInjectedTextConsumed: () => void;
  /** Files dropped anywhere on the page, to attach through the composer's own upload. */
  injectedFiles?: File[];
  onInjectedFilesConsumed: () => void;
  /** Imperative handle to send a spoken utterance together with the pending attachments. */
  handleRef: Ref<CommandLineHandle>;
  /** Context chips shown inside the card, above the input. */
  contextChips?: ReactNode;
}

/**
 * The overlay's composer bar: push-to-talk (hold in `ptt`, tap in `handsfree`; the big round
 * button on a phone) · the rich {@link CommandLine} (`@` mentions, `#` scope, `/` skills, attach,
 * model picker — configured exactly as the old dock did) · send. The PTT sits in a
 * `data-ptt-allow` wrapper so Space still talks while it holds focus after a click.
 */
export function ZibbyComposer({
  compact,
  mode,
  listening,
  level,
  onPressTalk,
  onReleaseTalk,
  thinking,
  commands,
  queued,
  queueHeld,
  onStop,
  onRemoveQueued,
  onResumeQueue,
  model,
  onModelChange,
  onSend,
  onScopeChange,
  onSkillChange,
  injectedText,
  onInjectedTextConsumed,
  injectedFiles,
  onInjectedFilesConsumed,
  handleRef,
  contextChips,
}: ZibbyComposerProps) {
  const t = useTranslations("zibby");
  const tChat = useTranslations("chat");
  const tierLabel = useTierLabel();
  const modelOptions = CHAT_MODELS.map((m) => ({ value: m, label: tierLabel(m) }));
  const [hasAttachments, setHasAttachments] = useState(false);
  const hold = mode === "ptt";

  // `data-ptt-allow`: Space still talks while the PTT button holds focus after a click. The host
  // focuses the input on open.
  return (
    <Stack gap="100">
      {queued.length > 0 ? (
        <ZibbyQueue
          data-testid={ZibbyComposerTestId.QueueStrip}
          header={
            queueHeld ? t("composer.queueHeld") : t("composer.queueTitle", { count: queued.length })
          }
          label={t("composer.queueLabel")}
        >
          {queued.map((entry, index) => {
            const held = queueHeld && index === 0;
            return (
              <ZibbyQueueRow
                actions={
                  <>
                    {held ? (
                      <Button
                        aria-label={t("composer.queueSend")}
                        data-testid={ZibbyComposerTestId.QueueSend}
                        icon="play"
                        intent="ghost"
                        onClick={onResumeQueue}
                        size="sm"
                      />
                    ) : null}
                    <Button
                      aria-label={t("composer.queueRemove")}
                      data-testid={ZibbyComposerTestId.QueueRemove}
                      icon="x"
                      intent="ghost"
                      onClick={() => onRemoveQueued(entry.turnId)}
                      size="sm"
                    />
                  </>
                }
                data-testid={ZibbyComposerTestId.QueueItem}
                held={held}
                index={index + 1}
                key={entry.turnId}
                status={held ? t("composer.queueHeldRow") : undefined}
              >
                {entry.text}
              </ZibbyQueueRow>
            );
          })}
        </ZibbyQueue>
      ) : null}
      <ZibbyComposerBar label={t("composer.label")} top={contextChips}>
        <CommandLine
          allowSkillMentions
          bareFrame
          frameless
          hideLabel
          inline
          multipleTargets
          showAttach
          stacked
          attachIcon="paperclip"
          bottomEnd={
            thinking ? (
              <ZibbyStopButton
                data-testid={ZibbyComposerTestId.Stop}
                label={t("composer.stopAria")}
                onClick={onStop}
              >
                {t("composer.stop")}
              </ZibbyStopButton>
            ) : undefined
          }
          bottomStart={
            <Container data-ptt-allow>
              <ZibbyPttButton
                active={listening}
                data-testid={ZibbyComposerTestId.Ptt}
                label={hold ? t("ptt.holdAria") : t("ptt.tapAria")}
                level={level}
                mode={hold ? "hold" : "tap"}
                onTalkEnd={hold ? onReleaseTalk : onPressTalk}
                onTalkStart={onPressTalk}
                size={compact ? "lg" : "sm"}
              />
            </Container>
          }
          chrome={false}
          handleRef={handleRef}
          injectedFiles={injectedFiles}
          injectedText={injectedText}
          label={t("composer.label")}
          leadingActions={
            <Container data-testid={ZibbyComposerTestId.ModelPicker}>
              <Dropdown
                mono
                plain
                aria-label={tChat("composer.model")}
                onChange={onModelChange}
                options={modelOptions}
                size="sm"
                value={model}
                variant="inline"
              />
            </Container>
          }
          maxRows={COMPOSER_MAX_ROWS}
          onAttachmentsChange={(set) => setHasAttachments(set.files.length > 0)}
          onInjectedFilesConsumed={onInjectedFilesConsumed}
          onInjectedTextConsumed={onInjectedTextConsumed}
          onScopeChange={onScopeChange}
          onSkillChange={onSkillChange}
          onSubmit={(text, _target, attachments, mentions) => onSend(text, mentions, attachments)}
          placeholder={
            hasAttachments ? t("composer.placeholderAttached") : t("composer.placeholder")
          }
          renderTrailing={({ submit }) => (
            // Always filled per the design — an empty draft is ignored by `submit` itself. While a
            // turn runs it still sends: the server queues the message behind the running turn.
            <ZibbySendButton
              data-testid={ZibbyComposerTestId.Send}
              label={t("composer.send")}
              onClick={submit}
            />
          )}
          scopeKinds={CHAT_SCOPE_KINDS}
          slashCommands={commands}
        />
      </ZibbyComposerBar>
    </Stack>
  );
}
