"use client";
import type { ReactNode, Ref } from "react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../utils/cn";
import { focusRingOffset } from "../../utils/focus";
import { Button } from "../Button/Button";
import { Icon } from "../Icon/Icon";

export enum ChatDockTestId {
  Root = "chat-dock-root",
  Transcript = "chat-dock-transcript",
  Header = "chat-dock-header",
  NewChatButton = "chat-dock-new-chat-button",
  CloseButton = "chat-dock-close-button",
  Messages = "chat-dock-messages",
  Footer = "chat-dock-footer",
  TargetChip = "chat-dock-target-chip",
  Composer = "chat-dock-composer",
  SidebarButton = "chat-dock-sidebar-button",
  Sidebar = "chat-dock-sidebar",
  Launcher = "chat-dock-launcher",
  HeaderStart = "chat-dock-header-start",
}

export interface ChatDockProps {
  /** Hides the dock without unmounting it, so its state survives. */
  hidden?: boolean;
  /** Controlled open state — omit to let `ChatDock` manage it internally. */
  open?: boolean;
  /** Initial state when uncontrolled. */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Message list — only rendered when open. */
  transcript?: ReactNode;
  /**
   * The composer bar — a render slot (input frame + send); `ChatDock` only positions it. Omit it
   * (form windows: new task / goal) and the footer is not rendered at all.
   */
  composer?: ReactNode;
  /** DS App mock O-20's target chip, e.g. "→ Dept: dev". */
  targetChip?: ReactNode;
  /** Shows a "+ New chat" header button when provided. */
  onNewChat?: () => void;
  newChatLabel?: string;
  closeLabel?: string;
  /**
   * Left sidebar content (e.g. conversation history). When provided, the header
   * gets a toggle that widens the dock to fit it.
   */
  sidebar?: ReactNode;
  /** Controlled sidebar state — omit to let `ChatDock` manage it internally. */
  sidebarOpen?: boolean;
  onSidebarOpenChange?: (open: boolean) => void;
  sidebarLabel?: string;
  /** Content at the left of the header, after the sidebar button (e.g. a picker). */
  headerStart?: ReactNode;
  /**
   * Phone mode: open, the dock is a full-screen panel (header, messages,
   * composer, no history sidebar).
   */
  compact?: boolean;
  /** Accessible name of the closed-state chat bubble. */
  launcherLabel?: string;
  /** Any change scrolls the message list to the bottom (also on open). */
  scrollKey?: unknown;
  ref?: Ref<HTMLDivElement>;
}

/**
 * DS.md §8's chat dock. Closed, it is a round chat bubble that `AppFrame`'s `dock`
 * slot floats bottom-right over the main content. Clicking it opens the
 * full-size conversation pane (header with NEW CHAT / CLOSE, scrolling messages,
 * target chip + composer; full-screen on phones, `compact`) and focuses the
 * composer. There is no small "mini chat" state.
 * Presentational only: transcript, composer and target chip are slots.
 */
export function ChatDock({
  open,
  defaultOpen = false,
  onOpenChange,
  transcript,
  composer,
  targetChip,
  onNewChat,
  newChatLabel = "Clear",
  closeLabel = "Close",
  sidebar,
  sidebarOpen,
  onSidebarOpenChange,
  sidebarLabel = "History",
  headerStart,
  compact = false,
  launcherLabel = "Open chat",
  scrollKey,
  hidden,
  ref,
}: ChatDockProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isOpen = open ?? internalOpen;
  const [internalSidebarOpen, setInternalSidebarOpen] = useState(false);
  const hasSidebar = sidebar != null && !compact;
  const isSidebarOpen = hasSidebar && (sidebarOpen ?? internalSidebarOpen);
  const setSidebar = (next: boolean) => {
    setInternalSidebarOpen(next);
    onSidebarOpenChange?.(next);
  };
  const toggleSidebar = () => setSidebar(!isSidebarOpen);
  const messagesRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };

  // scrollKey is a trigger-only dependency.

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollKey, isOpen]);

  // Opened from the bubble: the click unmounted the launcher, so focus fell to body.
  // Move it into the composer, but never steal it from another focused field.
  useEffect(() => {
    if (!isOpen) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    composerRef.current
      ?.querySelector<HTMLElement>("textarea, input:not([type=file]):not([type=hidden])")
      ?.focus();
  }, [isOpen]);

  // Esc closes an open dock from anywhere. A nested control that consumes Esc
  // itself (the composer's mention picker) prevents default / stops propagation.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!isOpen) {
    return (
      <div data-testid={ChatDockTestId.Root} hidden={hidden} ref={ref}>
        <button
          aria-label={launcherLabel}
          className={cn(
            "inline-flex h-12 w-12 cursor-pointer items-center justify-center rounded-full",
            "border border-accent bg-accent text-accent-contrast shadow-pop transition-colors",
            "hover:bg-accent-hover",
            focusRingOffset,
          )}
          data-testid={ChatDockTestId.Launcher}
          onClick={() => setOpen(true)}
          type="button"
        >
          <Icon name="chat" size="lg" stroke="medium" />
        </button>
      </div>
    );
  }

  return (
    <div
      className={cn(
        compact
          ? "fixed inset-0 z-50 flex flex-col overflow-hidden bg-sheet"
          : "flex max-w-[calc(100vw-40px)] flex-col overflow-hidden rounded-xl border border-line bg-sheet shadow-pop",
        // 33% of the AppFrame dock area (never under 420px), three quarters of its height
        // (pane basis 440px grows into the 75%), capped to the area.
        !compact &&
          (isSidebarOpen
            ? "max-h-full min-h-3/4 w-[max(660px,45%)]"
            : "max-h-full min-h-3/4 w-[max(420px,33%)]"),
        isSidebarOpen && "flex-row",
      )}
      data-testid={ChatDockTestId.Root}
      hidden={hidden}
      ref={ref}
    >
      {isSidebarOpen && (
        <div
          className="flex w-[240px] shrink-0 flex-col gap-2.5 overflow-y-auto border-r border-line p-3.5"
          data-testid={ChatDockTestId.Sidebar}
        >
          {sidebar}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          className={cn(
            "flex min-h-0 grow flex-col border-b border-line",
            compact ? "basis-0" : "basis-[440px]",
          )}
          data-testid={ChatDockTestId.Transcript}
        >
          <div
            className="flex items-center gap-2.5 border-b border-line px-3.5 py-3"
            data-testid={ChatDockTestId.Header}
          >
            {hasSidebar && (
              <Button
                aria-label={sidebarLabel}
                aria-pressed={isSidebarOpen}
                data-testid={ChatDockTestId.SidebarButton}
                icon="clock"
                intent="ghost"
                onClick={toggleSidebar}
                size="sm"
                title={sidebarLabel}
              />
            )}
            {headerStart != null ? (
              <div className="min-w-0 flex-1" data-testid={ChatDockTestId.HeaderStart}>
                {headerStart}
              </div>
            ) : (
              <div className="flex-1" />
            )}
            {onNewChat && (
              <Button
                data-testid={ChatDockTestId.NewChatButton}
                intent="secondary"
                onClick={onNewChat}
                size="sm"
              >
                {newChatLabel}
              </Button>
            )}
            <Button
              aria-label={closeLabel}
              data-testid={ChatDockTestId.CloseButton}
              icon="x"
              intent="ghost"
              onClick={() => setOpen(false)}
              size="sm"
              title={closeLabel}
            />
          </div>
          <div
            className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3.5"
            data-testid={ChatDockTestId.Messages}
            ref={messagesRef}
          >
            {transcript}
          </div>
        </div>

        {composer != null && (
          <div className="flex flex-col p-2" data-testid={ChatDockTestId.Footer}>
            {targetChip && (
              <span className="pb-2" data-testid={ChatDockTestId.TargetChip}>
                {targetChip}
              </span>
            )}
            <div className="min-w-0" data-testid={ChatDockTestId.Composer} ref={composerRef}>
              {composer}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
