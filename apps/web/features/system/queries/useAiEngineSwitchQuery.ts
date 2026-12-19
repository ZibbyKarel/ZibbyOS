import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for the AI engine switch status. Sits under the `["system"]` prefix. */
export function getAiEngineSwitchQueryKey() {
  return ["system", "ai-engine-switch"] as const;
}

/** The active engine, a queued switch and the active run count (`GET /api/system/ai-engine-switch`). */
export function useAiEngineSwitchQuery() {
  return apiClient.aiEngineSwitch.getStatus.useQuery({
    queryKey: getAiEngineSwitchQueryKey(),
    select: selectApiResponseBody,
  });
}
