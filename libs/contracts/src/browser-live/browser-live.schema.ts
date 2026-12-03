import { z } from "zod";

/** A browser profile name (`browser-profiles/<profile>`); the chat's own browser is `chat`. */
export const BrowserLiveProfileSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
  .default("chat");

export const BrowserLiveQuerySchema = z.object({ profile: BrowserLiveProfileSchema });
export type BrowserLiveQuery = z.infer<typeof BrowserLiveQuerySchema>;

/**
 * One event on `GET /api/browser/live/stream` (SSE). Read-only view of a headless browser an agent
 * drives: `status` flips between `offline` (no browser behind the profile) and `live`, `info` carries
 * the active tab's address, `frame` a base64 JPEG of it.
 */
export const BrowserLiveEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status"), state: z.enum(["offline", "live"]) }),
  z.object({ type: z.literal("info"), url: z.string(), title: z.string() }),
  z.object({
    type: z.literal("frame"),
    data: z.string(),
    width: z.number(),
    height: z.number(),
  }),
]);
export type BrowserLiveEvent = z.infer<typeof BrowserLiveEventSchema>;
