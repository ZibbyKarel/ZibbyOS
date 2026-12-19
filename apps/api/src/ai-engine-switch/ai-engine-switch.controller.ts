import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { aiEngineSwitchContract } from "@zibby/contracts";
import { requireOperatorTokenIf } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { SystemConfigStore } from "../system/system-config.store";
import { AiEngineSwitchService } from "./ai-engine-switch.service";

/** Implements `aiEngineSwitchContract` — read the switch state, request an engine change. */
@Controller()
export class AiEngineSwitchController {
  constructor(
    private readonly switcher: AiEngineSwitchService,
    private readonly config: SystemConfigStore,
    private readonly tokens: OperatorTokenService,
  ) {}

  @TsRestHandler(aiEngineSwitchContract)
  handler() {
    return tsRestHandler(aiEngineSwitchContract, {
      getStatus: async () => ({ status: 200, body: this.switcher.status() }),
      request: async ({ body, headers }) => {
        const cur = this.config.current();
        // Only a real change (or cancelling a pending one) is operator-only; a no-op is free.
        requireOperatorTokenIf(
          body.engine !== cur.aiEngine || cur.pendingAiEngine !== undefined,
          this.tokens,
          headers,
          "Switching the AI engine",
        );
        return { status: 200, body: await this.switcher.request(body.engine) };
      },
    });
  }
}
