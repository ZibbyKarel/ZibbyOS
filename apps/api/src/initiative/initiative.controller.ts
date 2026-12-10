import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { initiativeContract } from "@zibby/contracts";
import { InitiativeService } from "./initiative.service";

/** Implements `initiativeContract`: the one read view of the Initiative engine. */
@Controller()
export class InitiativeController {
  constructor(private readonly initiative: InitiativeService) {}

  @TsRestHandler(initiativeContract)
  handler() {
    return tsRestHandler(initiativeContract, {
      getInitiative: async () => ({ status: 200, body: await this.initiative.status() }),
    });
  }
}
