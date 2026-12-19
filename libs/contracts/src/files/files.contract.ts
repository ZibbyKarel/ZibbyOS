import { initContract } from "@ts-rest/core";
import { ErrorSchema } from "../common.schema";
import {
  FolderListingSchema,
  FolderQuerySchema,
  PasteBodySchema,
  PasteResultSchema,
  RegisterFileBodySchema,
  RegisteredFileSchema,
  RenameEntryBodySchema,
  RenamedEntrySchema,
} from "./files.schema";

const c = initContract();

/**
 * The chat side panel's folder browser (todo-28). All routes answer loopback callers only and
 * apply the `show_file` path policy (`fileDenial`): only the browse roots (home, `/Volumes/<name>`,
 * temp / worktree folders), no hidden / protected / `Library` / secret-looking paths. The raw byte routes stay on `/api/files/:fileId`.
 */
export const filesContract = c.router(
  {
    listFolder: {
      method: "GET",
      path: "/folders",
      query: FolderQuerySchema,
      responses: { 200: FolderListingSchema, 403: ErrorSchema, 404: ErrorSchema },
      summary:
        "List a folder under a browse root: home, a mounted volume or temp (hidden and denied entries omitted)",
    },
    renameEntry: {
      method: "POST",
      path: "/folders/rename",
      body: RenameEntryBodySchema,
      responses: {
        200: RenamedEntrySchema,
        400: ErrorSchema,
        403: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
      },
      summary: "Rename a file or folder within its folder (409 when the name is taken)",
    },
    pasteEntries: {
      method: "POST",
      path: "/folders/paste",
      body: PasteBodySchema,
      responses: {
        200: PasteResultSchema,
        400: ErrorSchema,
        403: ErrorSchema,
        404: ErrorSchema,
        409: ErrorSchema,
      },
      summary: "Copy or move files / folders into a folder (a taken name gets a free 'copy' name)",
    },
    registerFile: {
      method: "POST",
      path: "/files",
      body: RegisterFileBodySchema,
      responses: { 200: RegisteredFileSchema, 403: ErrorSchema },
      summary: "Register a file for the chat side panel; returns its file id",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type FilesContract = typeof filesContract;
