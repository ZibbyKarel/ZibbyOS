import { Controller, UseGuards } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { gateRulesContract } from "@zibby/contracts";
import { OperatorTokenGuard } from "../approvals/operator-token.guard";
import { unknownDepartment422 } from "../departments/departments.errors";
import { DepartmentsStorageService } from "../departments/departments.storage.service";
import { makeErrorMapper } from "../shared/http/error-mapping";
import {
  GateRuleNotFoundError,
  InvalidGateRuleIdError,
  SystemGateRuleError,
} from "./gate-rules.errors";
import { GateRulesStorageService } from "./gate-rules.storage.service";

const errors = makeErrorMapper("Gate rule", {
  missing: [GateRuleNotFoundError, InvalidGateRuleIdError],
});

const systemRule409 = (error: unknown) =>
  error instanceof SystemGateRuleError
    ? ({ status: 409, body: { message: error.message } } as const)
    : undefined;

/**
 * Implements `gateRulesContract` — CRUD over the global gate-rule catalog
 * (the "Pravidla schvalování" page). A thin HTTP wrapper over the storage service;
 * a missing id is a 404 (the storage layer is the arbiter). Every write needs the operator
 * token (401 otherwise); in-process callers of the storage service are not affected.
 *
 * NS2 F3a — no write-time harden-only 422 for department-tagged rules HERE, by
 * decision: the evaluator now lives downstream of this module (`GatesModule`
 * imports `GateRulesModule` to feed the per-department bucket), so injecting
 * `GateEvaluatorService` into this controller would close a module/import cycle
 * (gates ⇄ gate-rules — the madge guard rejects it). The guarantee is untouched:
 * `matchOnce`'s strictest-of-buckets makes a weakening catalog rule inert at eval
 * time (the floor still wins), which is the actual security boundary — the 422
 * would only have been a write-time UX nicety (`validateDepartmentRuleHardenOnly`
 * exists on the evaluator for any future caller that sits above both modules).
 */
@Controller()
@UseGuards(OperatorTokenGuard)
export class GateRulesController {
  constructor(
    private readonly store: GateRulesStorageService,
    /** D-022: a rule's optional `department` tag must name a stored department. */
    private readonly departments: DepartmentsStorageService,
  ) {}

  @TsRestHandler(gateRulesContract)
  handler() {
    return tsRestHandler(gateRulesContract, {
      listGateRules: async () => ({ status: 200, body: { rules: await this.store.list() } }),

      createGateRule: async ({ body }) => {
        const missing = await this.departments.firstMissing([body.department]);
        if (missing) return unknownDepartment422(missing);
        return { status: 201, body: await this.store.create(body) } as const;
      },

      updateGateRule: async ({ params: { id }, body }) => {
        const missing = await this.departments.firstMissing([body.department]);
        if (missing) return unknownDepartment422(missing);
        // A computed rule's decision comes from the autonomy actions, whose raise needs the
        // operator token: a PUT here (e.g. `floor-pr.merge` → allow) is a 409, even with the token.
        return errors.or404(id, () => this.store.update(id, body), systemRule409);
      },

      deleteGateRule: ({ params: { id } }) =>
        errors.or404(
          id,
          async () => {
            await this.store.remove(id);
            return { id };
          },
          systemRule409,
        ),
    });
  }
}
