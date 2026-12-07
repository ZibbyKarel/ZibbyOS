import { initContract } from "@ts-rest/core";
import { ErrorSchema } from "../common.schema";
import {
  FolderListingSchema,
  FolderQuerySchema,
  RegisterFileBodySchema,
  RegisteredFileSchema,
} from "./files.schema";

const c = initContract();

/**
 * The chat side panel's folder browser (todo-28). Both routes answer loopback callers only and
 * apply the `show_file` path policy (`fileDenial`): home directory only, no hidden / protected /
 * `~/Library` / secret-looking paths. The raw byte routes stay on `/api/files/:fileId`.
 */
export const filesContract = c.router(
  {
    listFolder: {
      method: "GET",
      path: "/folders",
      query: FolderQuerySchema,
      responses: { 200: FolderListingSchema, 403: ErrorSchema, 404: ErrorSchema },
      summary: "List a folder under the home directory (hidden and denied entries omitted)",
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
