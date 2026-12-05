"use client";

import type { ChatTranscript } from "@zibby/contracts";
import { useEffect, useRef } from "react";
import { apiClient } from "../../../state/api";
import { useChat } from "../ChatContext";
import { useMarkChatSeenMutation } from "../mutations/useMarkChatSeenMutation";

/**
 * One-shot reopen restore (herdr-like): once the server's active transcript is read, decide
 * which conversation the thread shows and mark it seen.
 *
 * The id persisted in localStorage (what `ChatProvider` holds on mount) wins while the server
 * still knows it (`markSeen` answers 200); otherwise the server's active conversation is
 * adopted. Marking seen also moves the server's `active.json`, so both sides stay in sync.
 * Later refetches of the active thread never yank the operator off the open conversation.
 */
export function useChatSessionRestore(transcript: ChatTranscript | undefined): void {
  const { conversationId, setConversationId, setMessages } = useChat();
  const markSeen = useMarkChatSeenMutation();
  const markSeenRef = useRef(markSeen.mutateAsync);
  const storedId = useRef(conversationId);
  const restored = useRef(false);
  useEffect(() => {
    markSeenRef.current = markSeen.mutateAsync;
  });

  useEffect(() => {
    if (!transcript || restored.current) return;
    restored.current = true;

    const adopt = (next: ChatTranscript) => {
      setConversationId(next.conversationId);
      setMessages(next.messages);
      void markSeenRef.current({ params: { conversationId: next.conversationId } });
    };
    const stored = storedId.current;
    if (!stored || stored === transcript.conversationId) {
      adopt(transcript);
      return;
    }
    // Only a conversation the server still has (200) beats the server's active one. `markSeen`
    // doubles as the existence probe: it 404s for an unknown id. On that fallback the server's
    // active conversation is adopted and marked seen too (which also moves `active.json` to it),
    // so the thread shown and the server's active session never disagree.
    void (async () => {
      try {
        const seen = await markSeenRef.current({ params: { conversationId: stored } });
        if (seen.status === 200) {
          const res = await apiClient.chat.getTranscript.query({
            query: { conversationId: stored },
          });
          if (res.status === 200) {
            setConversationId(res.body.conversationId);
            setMessages(res.body.messages);
            return;
          }
        }
      } catch {
        // Unreachable or gone: fall through to the server's active conversation.
      }
      adopt(transcript);
    })();
  }, [transcript, setConversationId, setMessages]);
}
