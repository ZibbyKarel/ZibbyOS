import { apiClient } from "../../../state/api";
import { makeInvalidatingMutation } from "../../../state/makeInvalidatingMutation";

/** The `["system"]` prefix: covers the switch status and the system config. */
const getSystemQueryKey = () => ["system"] as const;

/** Request an AI engine switch (`PUT /api/system/ai-engine-switch`); queued while runs are active. */
export const useSwitchAiEngineMutation = makeInvalidatingMutation(
  apiClient.aiEngineSwitch.request.useMutation,
  getSystemQueryKey,
);
