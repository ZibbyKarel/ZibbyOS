import { apiErrorMessage } from "../../state/apiErrorMessage";

/** The API's 422 for a folder the download policy refuses (`Folder not allowed: <why>`). */
export function isFolderRefusal(error: unknown): boolean {
  return apiErrorMessage(error)?.startsWith("Folder not allowed") ?? false;
}
