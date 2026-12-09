import { useMutation } from "@tanstack/react-query";
import type { Attachment } from "@zibby/contracts";
import { API_URL } from "../../../state/api";

export interface UploadedSet {
  attachmentSetId: string;
  files: Attachment[];
}

export interface UploadTaskAttachmentsVariables {
  files: File[];
  /** Append to this still-pending set instead of creating a new one. The response carries
   *  the FULL resulting file list (existing + new). */
  attachmentSetId?: string;
}

/**
 * Upload files for a task (`POST /api/tasks/attachments`) as multipart
 * `FormData`. Goes over raw `fetch` rather than the ts-rest client: the route
 * is multipart, not JSON, and the browser must set its own `Content-Type`
 * boundary — no header is set here.
 *
 * With `attachmentSetId` the files are ADDED to that pending set (the composer's
 * "attach more" path); without it a new set is created.
 *
 * Posts to the API origin (`API_URL`), never a bare relative path — the API
 * is a separate server from the Next.js app, with no `/api` rewrite/proxy.
 */
export function useUploadTaskAttachmentsMutation() {
  return useMutation<UploadedSet, Error, UploadTaskAttachmentsVariables>({
    mutationFn: async ({ files, attachmentSetId }) => {
      const form = new FormData();
      // Text fields go BEFORE the files so multer has them when it handles the file parts.
      if (attachmentSetId) form.append("attachmentSetId", attachmentSetId);
      for (const file of files) form.append("files", file, file.name);
      const res = await fetch(`${API_URL}/api/tasks/attachments`, {
        method: "POST",
        credentials: "include",
        body: form,
      });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);
      return (await res.json()) as UploadedSet;
    },
  });
}
