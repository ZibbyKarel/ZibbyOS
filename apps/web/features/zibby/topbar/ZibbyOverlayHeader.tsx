"use client";

import {
  Button,
  Copyable,
  type StateTone,
  ToggleField,
  ZibbyIconButton,
  ZibbyPresence,
  ZibbyTopBarMenu,
} from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";
import { useChatTranscriptQuery } from "../../chat/queries/useChatTranscriptQuery";
import { useLogMode } from "../../runs/useLogMode";
import type { ZibbyConversations } from "../conversations";
import { formatElapsed } from "../conversations/elapsed";

export enum ZibbyOverlayHeaderTestId {
  FocusToggle = "zibby-overlay-header-focus-toggle",
  New = "zibby-overlay-header-new",
  History = "zibby-overlay-header-history",
  SessionId = "zibby-overlay-header-session-id",
}

export interface ZibbyOverlayHeaderActionsProps {
  conversations: ZibbyConversations;
  /** The active conversation has no messages — "Clear" has nothing to clear. */
  threadEmpty: boolean;
  /** Starts the inline rename of the title in the presence. */
  onRename: () => void;
  /** Phone: icon-only actions plus the history toggle (there is no collapsed strip). */
  compact: boolean;
  historyOpen: boolean;
  onHistoryToggle: () => void;
  /** Id of the history panel (`aria-controls`). */
  historyControls?: string;
}

/**
 * The overlay header's actions, left of its close button: (phone) the history toggle, the focus /
 * full log switch (the shared {@link useLogMode}, also flipped by `/focus`), "New chat" and the ⋯ menu (Rename · Clear · Delete). Actions the conversations hook treats as
 * no-ops while a turn is in flight are disabled.
 */
export function ZibbyOverlayHeaderActions({
  conversations,
  threadEmpty,
  onRename,
  compact,
  historyOpen,
  onHistoryToggle,
  historyControls,
}: ZibbyOverlayHeaderActionsProps) {
  const t = useTranslations("zibby");
  const tLive = useTranslations("runs.live");
  const [logMode, setLogMode] = useLogMode();
  const { activeId, busy } = conversations;
  return (
    <>
      {compact && (
        <ZibbyIconButton
          aria-controls={historyControls}
          aria-expanded={historyOpen}
          data-testid={ZibbyOverlayHeaderTestId.History}
          icon="layout"
          label={t("topBar.history")}
          onClick={onHistoryToggle}
        />
      )}
      <ToggleField
        checked={logMode === "focus"}
        data-testid={ZibbyOverlayHeaderTestId.FocusToggle}
        label={tLive("focusMode")}
        labelCase="normal"
        onChange={(on) => setLogMode(on ? "focus" : "full")}
        size="sm"
      />
      <Button
        aria-label={compact ? t("topBar.new") : undefined}
        data-testid={ZibbyOverlayHeaderTestId.New}
        disabled={busy}
        icon="plus"
        intent="ghost"
        onClick={conversations.startNew}
        size="sm"
        title={`${t("topBar.new")} (${t("topBar.newKbd")})`}
      >
        {compact ? null : t("topBar.new")}
      </Button>
      <ZibbyTopBarMenu
        items={[
          {
            id: "rename",
            label: t("topBar.rename"),
            icon: "pen",
            disabled: activeId === null,
            onSelect: onRename,
          },
          {
            id: "clear",
            label: t("topBar.clear"),
            icon: "retry",
            disabled: threadEmpty || busy,
            kbd: t("topBar.clearKbd"),
            onSelect: conversations.clearActive,
          },
          {
            id: "delete",
            label: t("topBar.delete"),
            icon: "trash",
            danger: true,
            disabled: activeId === null || busy,
            onSelect: () => {
              if (activeId) conversations.remove(activeId);
            },
          },
        ]}
        label={t("topBar.menu")}
      />
    </>
  );
}

/** `m:ss` since `since`, ticking every second. A leaf, so the tick re-renders only itself. */
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return <>{formatElapsed(since, now)}</>;
}

export interface ZibbyOverlayPresenceProps {
  conversations: ZibbyConversations;
  renaming: boolean;
  onRenamingChange: (renaming: boolean) => void;
  tone: StateTone;
  /** The state label node (the host marks it with its own test id). */
  status: ReactNode;
  /** ISO start of the running turn; shows the ticking elapsed time. */
  since: string | null;
}

/** The header presence: the conversation title (click to rename) over the state line. */
export function ZibbyOverlayPresence({
  conversations,
  renaming,
  onRenamingChange,
  tone,
  status,
  since,
}: ZibbyOverlayPresenceProps) {
  const t = useTranslations("zibby");
  const tChat = useTranslations("chat");
  const { activeId } = conversations;
  // Null until the first turn is captured; the transcript cache is invalidated when a turn lands.
  const sessionId = useChatTranscriptQuery(activeId ?? undefined).data?.sessionId;
  return (
    <ZibbyPresence
      elapsed={since ? <Elapsed since={since} /> : undefined}
      live={tone === "working" || tone === "blocked"}
      onRename={activeId ? (next) => conversations.rename(activeId, next) : undefined}
      onRenamingChange={onRenamingChange}
      renameHint={t("topBar.titleHint")}
      renaming={renaming}
      status={status}
      subtitle={
        sessionId ? (
          <Copyable
            copiedLabel={tChat("sessionId.copied")}
            copyLabel={tChat("sessionId.copy")}
            text={sessionId}
          >
            <span data-testid={ZibbyOverlayHeaderTestId.SessionId} title={sessionId}>
              {sessionId.slice(0, 8)}…
            </span>
          </Copyable>
        ) : undefined
      }
      title={conversations.activeTitle}
      titleInputLabel={t("topBar.titleInput")}
      tone={tone}
    />
  );
}
