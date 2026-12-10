import { useMutation } from "@tanstack/react-query";
import { API_URL } from "../../../state/api";
import type { UploadedSet } from "./useUploadTaskAttachmentsMutation";

export interface DeleteTaskAttachmentVariables {
  attachmentSetId: string;
  name: string;
}

/**
 * Remove ONE file from a still-pending attachment set
 * (`DELETE /api/tasks/attachments/:setId/:name`) so it is really not sent with the
 * message. Resolves with the remaining files. Raw `fetch` like the upload — the route
 * is a plain Nest route beside the multipart one, not a ts-rest handler.
 */
export function useDeleteTaskAttachmentMutation() {
  return useMutation<UploadedSet, Error, DeleteTaskAttachmentVariables>({
    mutationFn: async ({ attachmentSetId, name }) => {
      const res = await fetch(
        `${API_URL}/api/tasks/attachments/${encodeURIComponent(attachmentSetId)}/${encodeURIComponent(name)}`,
        { method: "DELETE", credentials: "include" },
      );
      if (!res.ok) throw new Error(`Remove failed (${res.status})`);
      return (await res.json()) as UploadedSet;
    },
  });
}
