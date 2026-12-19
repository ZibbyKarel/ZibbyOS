import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { ErrorSchema } from "../common.schema";
import { AiEngineSchema } from "../ai-providers/ai-providers.schema";

const c = initContract();

export const AiEngineSwitchStatusSchema = z.object({
  engine: AiEngineSchema,
  pending: AiEngineSchema.nullable(),
  activeRuns: z.number().int().min(0),
});
export type AiEngineSwitchStatus = z.infer<typeof AiEngineSwitchStatusSchema>;

/** Runtime AI engine switch: queued until no run is active (operator token to request). */
export const aiEngineSwitchContract = c.router(
  {
    getStatus: {
      method: "GET",
      path: "/system/ai-engine-switch",
      responses: { 200: AiEngineSwitchStatusSchema },
      summary: "Current engine, pending switch and active run count",
    },
    request: {
      method: "PUT",
      path: "/system/ai-engine-switch",
      body: z.object({ engine: AiEngineSchema }),
      responses: { 200: AiEngineSwitchStatusSchema, 401: ErrorSchema },
      summary: "Request an engine switch (applies when no run is active)",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type AiEngineSwitchContract = typeof aiEngineSwitchContract;
