import { Controller, Inject } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { commandsContract } from "@zibby/contracts";
import { makeErrorMapper } from "../shared/http/error-mapping";
import {
  CommandConflictError,
  CommandNotFoundError,
  InvalidCommandIdError,
} from "./commands.errors";
import { COMMAND_USAGE, RegistryUsageStore } from "../shared/registry-usage.store";
import { CommandsStorageService } from "./commands.storage.service";

const errors = makeErrorMapper("Command", {
  missing: [CommandNotFoundError, InvalidCommandIdError],
  conflict: [CommandConflictError],
});

/**
 * Implements `commandsContract` against the file-backed storage service. Mirrors
 * `SkillsController`: bodies/params validated against the contract Zod schemas by
 * `@ts-rest/nest`; conflicts → 409, missing/unsafe id → 404.
 */
@Controller()
export class CommandsController {
  constructor(
    private readonly storage: CommandsStorageService,
    @Inject(COMMAND_USAGE) private readonly usage: RegistryUsageStore,
  ) {}

  @TsRestHandler(commandsContract)
  handler() {
    return tsRestHandler(commandsContract, {
      createCommand: ({ body }) => errors.created(() => this.storage.create(body)),

      listCommands: async () => {
        const [items, usage] = await Promise.all([this.storage.list(), this.usage.all()]);
        return {
          status: 200,
          body: items.map((item) => ({ ...item, usage: RegistryUsageStore.of(usage, item.id) })),
        };
      },

      getCommand: ({ params: { id } }) =>
        errors.or404(id, async () => {
          const [item, usage] = await Promise.all([this.storage.get(id), this.usage.all()]);
          return { ...item, usage: RegistryUsageStore.of(usage, id) };
        }),

      updateCommand: ({ params: { id }, body }) =>
        errors.or404(id, () => this.storage.update(id, body)),

      deleteCommand: ({ params: { id } }) =>
        errors.or404(id, async () => {
          await this.storage.delete(id);
          await this.usage.remove(id);
          return { id };
        }),
    });
  }
}
