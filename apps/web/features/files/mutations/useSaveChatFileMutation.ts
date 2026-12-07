import { useMutation, useQueryClient } from "@tanstack/react-query";
import { chatFileUrl } from "../fileUrl";
import { getChatFileTextQueryKey } from "../queries";

/**
 * Write a registered text / markdown chat file back (`PUT /api/files/:id`, plain fetch like the
 * raw read route); refreshes the cached text. A non-OK response is a mutation error.
 */
export function useSaveChatFileMutation(fileId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (text: string) => {
      const res = await fetch(chatFileUrl(fileId), {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: getChatFileTextQueryKey(fileId) }),
  });
}
