import type { AiEngine } from "@zibby/contracts";
import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for the composer's slash commands (per engine and project). */
export function getChatCommandsQueryKey(engine: AiEngine, projectId?: string) {
  return ["chat", "commands", engine, projectId ?? null] as const;
}

/**
 * The `/` commands (`GET /api/chat/commands`): builtins in fixed order, then the operator's
 * custom ones, each with its availability on `engine`.
 */
export function useChatCommandsQuery(engine: AiEngine, projectId?: string) {
  return apiClient.chat.listChatCommands.useQuery({
    queryKey: getChatCommandsQueryKey(engine, projectId),
    queryData: { query: { engine, ...(projectId ? { projectId } : {}) } },
    select: selectApiResponseBody,
  });
}
