import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { GlobalGateRuleSchema } from "./gate.schema";

const c = initContract();

/**
 * The global gate rules — a read-only overview. The list is computed from the autonomy
 * actions (system rules + one rule per `pushBranches` entry); set them in the autonomy levels.
 */
export const gateRulesContract = c.router(
  {
    listGateRules: {
      method: "GET",
      path: "/gate-rules",
      responses: { 200: z.object({ rules: z.array(GlobalGateRuleSchema) }) },
      summary: "List the computed gate rules (read-only; set in the autonomy levels)",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type GateRulesContract = typeof gateRulesContract;
