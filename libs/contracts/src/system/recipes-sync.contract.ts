import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { EmptyBodySchema, ErrorSchema } from "../common.schema";

const c = initContract();

export const RecipesSyncResultSchema = z.object({
  status: z.enum([
    "updated",
    "up-to-date",
    "pushed",
    "pending",
    "blocked",
    "conflict",
    "skipped",
    "failed",
    "cloned",
  ]),
  reason: z.string().optional(),
  before: z.string().optional(),
  after: z.string().optional(),
  /** `check:recipes` problems or secret findings (`blocked`). Never carries a secret value. */
  problems: z.array(z.string()).optional(),
});
export type RecipesSyncResult = z.infer<typeof RecipesSyncResultSchema>;

export const RecipesRepoStateSchema = z.enum([
  "clean",
  "pending",
  "dirty",
  "unpushed",
  "behind",
  "conflict",
  "blocked",
  "error",
  "not-configured",
]);
export type RecipesRepoState = z.infer<typeof RecipesRepoStateSchema>;

/** Local view of the recipes checkout; `behind` is as of the last fetch. */
export const RecipesStatusSchema = z.object({
  state: RecipesRepoStateSchema,
  /** The checkout this process reads (fixed until restart). */
  path: z.string(),
  /** The configured path differs from {@link path}: restart to apply. */
  restartRequired: z.boolean(),
  remote: z.string().nullable(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  uncommitted: z.number().int().nonnegative(),
  /** Uncommitted paths (capped). */
  files: z.array(z.string()),
  unpushed: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  problems: z.array(z.string()),
  lastSyncAt: z.string().datetime().nullable(),
  error: z.string().nullable(),
});
export type RecipesStatus = z.infer<typeof RecipesStatusSchema>;

/** The recipes checkout: two-way sync with its origin `main` (operator token) and its status. */
export const recipesSyncContract = c.router(
  {
    sync: {
      method: "POST",
      path: "/system/recipes-sync",
      body: EmptyBodySchema,
      responses: { 200: RecipesSyncResultSchema, 401: ErrorSchema },
      summary: "Commit checked local changes, rebase on origin/main and push (never forces)",
    },
    status: {
      method: "GET",
      path: "/system/recipes-status",
      responses: { 200: RecipesStatusSchema },
      summary: "Local state of the recipes checkout (no network)",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type RecipesSyncContract = typeof recipesSyncContract;
