import { Controller, Inject, UseGuards } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { hooksContract } from "@zibby/contracts";
import { OperatorTokenGuard } from "../approvals/operator-token.guard";
import { makeErrorMapper } from "../shared/http/error-mapping";
import { HookConflictError, HookNotFoundError, InvalidHookIdError } from "./hooks.errors";
import { HOOK_USAGE, RegistryUsageStore } from "../shared/registry-usage.store";
import { HooksStorageService } from "./hooks.storage.service";

const errors = makeErrorMapper("Hook", {
  missing: [HookNotFoundError, InvalidHookIdError],
  conflict: [HookConflictError],
});

/**
 * Implements `hooksContract` against the file-backed storage service. Mirrors
 * `SkillsController`: bodies/params validated against the contract Zod schemas by
 * `@ts-rest/nest`; conflicts → 409, missing/unsafe id → 404. Every write needs the
 * operator token (401 otherwise) — a hook's command runs inside every run; in-process
 * callers of the storage service (the runner reading the catalog) are not affected.
 */
@Controller()
@UseGuards(OperatorTokenGuard)
export class HooksController {
  constructor(
    private readonly storage: HooksStorageService,
    @Inject(HOOK_USAGE) private readonly usage: RegistryUsageStore,
  ) {}

  @TsRestHandler(hooksContract)
  handler() {
    return tsRestHandler(hooksContract, {
      createHook: ({ body }) => errors.created(() => this.storage.create(body)),

      listHooks: async () => {
        const [items, usage] = await Promise.all([this.storage.list(), this.usage.all()]);
        return {
          status: 200,
          body: items.map((item) => ({ ...item, usage: RegistryUsageStore.of(usage, item.id) })),
        };
      },

      getHook: ({ params: { id } }) =>
        errors.or404(id, async () => {
          const [item, usage] = await Promise.all([this.storage.get(id), this.usage.all()]);
          return { ...item, usage: RegistryUsageStore.of(usage, id) };
        }),

      updateHook: ({ params: { id }, body }) =>
        errors.or404(id, () => this.storage.update(id, body)),

      deleteHook: ({ params: { id } }) =>
        errors.or404(id, async () => {
          await this.storage.delete(id);
          await this.usage.remove(id);
          return { id };
        }),
    });
  }
}
