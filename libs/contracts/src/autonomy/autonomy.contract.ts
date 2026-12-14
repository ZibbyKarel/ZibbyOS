import { initContract } from "@ts-rest/core";
import { ErrorSchema } from "../common.schema";
import { AutonomyStatusSchema, SetAutonomyInputSchema } from "./autonomy.schema";

const c = initContract();

/**
 * Autonomy levels and the pause switch. Resuming and raising any cell need the operator token
 * (401 without); pausing and lowering never do — tightening is always allowed, so the operator
 * chat can pause too (Law 4: nothing but the token can widen what ZIBBY does alone).
 */
// The route stays `/api/autopilot`: older desktop builds and remote instances still call it.
export const autonomyContract = c.router(
  {
    getAutonomy: {
      method: "GET",
      path: "/autopilot",
      responses: { 200: AutonomyStatusSchema },
      summary: "Autonomy levels, paused, since when, by whom, and the pending approvals count",
    },
    setAutonomy: {
      method: "PUT",
      path: "/autopilot",
      body: SetAutonomyInputSchema,
      responses: { 200: AutonomyStatusSchema, 401: ErrorSchema },
      summary: "Pause/resume and set autonomy levels (resume and raise need the operator token)",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);

export type AutonomyContract = typeof autonomyContract;
