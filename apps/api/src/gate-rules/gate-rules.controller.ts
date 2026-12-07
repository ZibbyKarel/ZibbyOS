import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { gateRulesContract } from "@zibby/contracts";
import { unknownDepartment422 } from "../departments/departments.errors";
import { DepartmentsStorageService } from "../departments/departments.storage.service";
import { makeErrorMapper } from "../shared/http/error-mapping";
import {
  GateRuleNotFoundError,
  InvalidGateRuleIdError,
  SystemGateRuleError,
} from "./gate-rules.errors";
import { GateRulesStorageService, isSystemGateRule } from "./gate-rules.storage.service";

const errors = makeErrorMapper("Gate rule", {
  missing: [GateRuleNotFoundError, InvalidGateRuleIdError],
});

/**
 * Implements `gateRulesContract` — CRUD + reorder over the global gate-rule catalog
 * (the "Pravidla schvalování" page). A thin HTTP wrapper over the storage service;
 * a missing id is a 404 and a reorder that is not a permutation of the catalog is a
 * 422 (the storage layer is the single arbiter of both).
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

      reorderGateRules: async ({ body: { ids } }) => {
        const rules = await this.store.reorder(ids);
        if (!rules)
          return { status: 422, body: { message: "ids must be a permutation of the catalog" } };
        return { status: 200, body: { rules } };
      },

      updateGateRule: async ({ params: { id }, body }) => {
        // A system rule's decision comes from the autonomy actions, whose raise needs the
        // operator token: a tokenless PUT here (e.g. `floor-pr.merge` → allow) is refused.
        if (isSystemGateRule(id))
          return {
            status: 409,
            body: { message: `Gate rule "${id}" is a system rule: set it in the autonomy levels` },
          } as const;
        const missing = await this.departments.firstMissing([body.department]);
        if (missing) return unknownDepartment422(missing);
        return errors.or404(id, () => this.store.update(id, body));
      },

      deleteGateRule: ({ params: { id } }) =>
        errors.or404(
          id,
          async () => {
            await this.store.remove(id);
            return { id };
          },
          (error) =>
            error instanceof SystemGateRuleError
              ? ({ status: 409, body: { message: error.message } } as const)
              : undefined,
        ),
    });
  }
}
