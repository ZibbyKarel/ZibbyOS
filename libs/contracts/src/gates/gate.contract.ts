import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { GateEvaluationSchema, GateRuleSchema, IntendedActionSchema } from "./gate.schema";

const c = initContract();

/**
 * The gate policy engine: the floor (the rules computed from the autonomy actions) and a
 * dry-run `evaluate` for the UI. The runner calls the same evaluator in-process; this is the
 * thin HTTP wrapper over it.
 */
export const gatesContract = c.router(
  {
    getSystemPolicy: {
      method: "GET",
      path: "/gates/policy",
      responses: { 200: z.object({ rules: z.array(GateRuleSchema) }) },
      summary: "Read the global rules as the locked floor bucket",
    },
    evaluate: {
      method: "POST",
      path: "/gates/evaluate",
      body: z.object({ action: IntendedActionSchema }),
      responses: { 200: GateEvaluationSchema },
      summary: "Dry-run: evaluate an intended action against the floor",
    },
  },
  { pathPrefix: "/api", strictStatusCodes: true },
);
export type GatesContract = typeof gatesContract;
