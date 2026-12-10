import { initContract } from "@ts-rest/core";
import { InitiativeStatusSchema } from "./initiative.schema";

const c = initContract();

/**
 * Initiative engine I1 — a read-only watchlist. One read endpoint so the operator can see what it
 * does; there are no write endpoints (the watchlist is a vault note, the level is an Autopilot
 * capability).
 */
export const initiativeContract = c.router(
  {
    getInitiative: {
      method: "GET",
      path: "/initiative",
      responses: { 200: InitiativeStatusSchema },
      summary: "Initiative level, watchlist, today's curiosity budget and recent findings",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);

export type InitiativeContract = typeof initiativeContract;
