import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { EmptyBodySchema, ErrorSchema } from "../common.schema";

const c = initContract();

export const RecipesSyncResultSchema = z.object({
  status: z.enum(["updated", "up-to-date", "skipped", "failed", "cloned"]),
  reason: z.string().optional(),
  before: z.string().optional(),
  after: z.string().optional(),
});
export type RecipesSyncResult = z.infer<typeof RecipesSyncResultSchema>;

/** Fast-forward the recipes checkout from its origin (operator token). */
export const recipesSyncContract = c.router(
  {
    sync: {
      method: "POST",
      path: "/system/recipes-sync",
      body: EmptyBodySchema,
      responses: { 200: RecipesSyncResultSchema, 401: ErrorSchema },
      summary: "Fetch and fast-forward the recipes checkout (never merges, rebases or overwrites)",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type RecipesSyncContract = typeof recipesSyncContract;
