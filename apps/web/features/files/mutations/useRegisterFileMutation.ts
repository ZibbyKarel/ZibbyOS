import { apiClient } from "../../../state/api";

/**
 * POST /api/files — registers a file the operator clicked in the folder panel, so the file panel
 * can load it by id (same policy as `show_file`). Call: `.mutate({ body: { path } }, { onSuccess })`.
 */
export function useRegisterFileMutation() {
  return apiClient.files.registerFile.useMutation();
}
