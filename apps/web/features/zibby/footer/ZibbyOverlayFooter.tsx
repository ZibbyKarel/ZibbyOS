"use client";

import {
  Container,
  OptionToggle,
  Slider,
  ZibbyFooter,
  ZibbyFooterToggle,
  ZibbyIconButton,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";
import { formatShortcut } from "../shortcut/shortcut";
import { useShortcutPlatform, useZibbyShortcut } from "../shortcut/useZibbyShortcut";
import type { ZibbyVoiceMode } from "../voice/useZibbyVoice";
import {
  DEFAULT_HANDSFREE_PAUSE_MS,
  HANDSFREE_PAUSE_STEP_MS,
  MAX_HANDSFREE_PAUSE_MS,
  MIN_HANDSFREE_PAUSE_MS,
  readStoredPauseMs,
  subscribePauseMs,
  writeStoredPauseMs,
} from "../voice/voicePrefs";

export enum ZibbyOverlayFooterTestId {
  Mode = "zibby-overlay-footer-mode",
  Mute = "zibby-overlay-footer-mute",
  Pause = "zibby-overlay-footer-pause",
  StopSpeaking = "zibby-overlay-footer-stop-speaking",
}

export interface ZibbyOverlayFooterProps {
  mode: ZibbyVoiceMode;
  onModeChange: (mode: ZibbyVoiceMode) => void;
  muted: boolean;
  onMutedChange: (muted: boolean) => void;
  /** Neither the speakd daemon nor the browser can speak — the voice button says so. */
  voiceUnavailable?: boolean;
  /** Phone: no keyboard, so the shortcut hint is left out. */
  compact?: boolean;
  /** Zibby is reading a reply aloud — a stop square sits next to the voice toggle. */
  speaking?: boolean;
  onStopSpeaking?: () => void;
}

/**
 * The row under the composer: talk-mode switch ("Drž" / "Hands-free"), the voice
 * on/off toggle, and the hint with the REAL configured summon shortcut.
 */
export function ZibbyOverlayFooter({
  mode,
  onModeChange,
  muted,
  onMutedChange,
  voiceUnavailable = false,
  compact = false,
  speaking = false,
  onStopSpeaking,
}: ZibbyOverlayFooterProps) {
  const t = useTranslations("zibby");
  const tVoice = useTranslations("zibbyVoice");
  const { shortcut } = useZibbyShortcut();
  const platform = useShortcutPlatform();
  const pauseMs = useSyncExternalStore(
    subscribePauseMs,
    readStoredPauseMs,
    () => DEFAULT_HANDSFREE_PAUSE_MS,
  );
  const shortcutText = formatShortcut(shortcut, platform).join(" ");

  return (
    <ZibbyFooter
      end={
        mode === "handsfree" ? (
          <Container data-testid={ZibbyOverlayFooterTestId.Pause}>
            <Slider
              format={(ms) => t("footer.pauseValue", { seconds: ms / 1000 })}
              label={t("footer.pause")}
              max={MAX_HANDSFREE_PAUSE_MS}
              min={MIN_HANDSFREE_PAUSE_MS}
              onChange={writeStoredPauseMs}
              size="sm"
              step={HANDSFREE_PAUSE_STEP_MS}
              value={pauseMs}
            />
          </Container>
        ) : compact ? undefined : (
          <span>{t("footer.hint", { shortcut: shortcutText })}</span>
        )
      }
      start={
        <>
          <OptionToggle<ZibbyVoiceMode>
            ariaLabel={t("footer.mode")}
            onChange={onModeChange}
            options={[
              { id: "ptt", label: tVoice("mode.ptt") },
              { id: "handsfree", label: tVoice("mode.handsfree") },
            ]}
            size="sm"
            value={mode}
          />
          <ZibbyFooterToggle
            aria-pressed={muted}
            data-testid={ZibbyOverlayFooterTestId.Mute}
            disabled={voiceUnavailable}
            on={!muted && !voiceUnavailable}
            onClick={() => onMutedChange(!muted)}
          >
            {voiceUnavailable
              ? t("footer.voiceUnavailable")
              : muted
                ? t("footer.voiceOff")
                : t("footer.voiceOn")}
          </ZibbyFooterToggle>
          {speaking && !muted && !voiceUnavailable ? (
            <ZibbyIconButton
              data-testid={ZibbyOverlayFooterTestId.StopSpeaking}
              icon="stop"
              label={t("footer.stopSpeaking")}
              onClick={onStopSpeaking}
              size="xs"
            />
          ) : null}
        </>
      }
    />
  );
}
