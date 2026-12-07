import { useQuery } from "@tanstack/react-query";
import { chatFileUrl } from "../fileUrl";

/** The text viewer shows at most this many characters of a file. */
export const CHAT_FILE_TEXT_LIMIT = 1_048_576;

/** Cache key for one chat file's text. */
export function getChatFileTextQueryKey(fileId: string) {
  return ["files", "text", fileId] as const;
}

/**
 * A registered chat file's text (`GET /api/files/:id`, plain fetch — the route is raw, not ts-rest),
 * cut to {@link CHAT_FILE_TEXT_LIMIT} characters. A non-OK response is a query error.
 */
export function useChatFileTextQuery(fileId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: getChatFileTextQueryKey(fileId),
    // A local file that failed (404 / refused) won't succeed on a retry — show the error at once.
    retry: false,
    // The file can be edited between views: always refetch when it is shown again.
    staleTime: 0,
    queryFn: async () => {
      const res = await fetch(chatFileUrl(fileId), { credentials: "include" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // ponytail: reads the whole body before cutting it; stream with a reader if huge files show up.
      const text = await res.text();
      return {
        text: text.slice(0, CHAT_FILE_TEXT_LIMIT),
        truncated: text.length > CHAT_FILE_TEXT_LIMIT,
      };
    },
  });
}
