import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { MODEL_TIERS, type SystemConfig, systemContract } from "@zibby/contracts";
import { requireOperatorTokenIf } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { SystemConfigStore } from "./system-config.store";

/** Implements `systemContract` — the operator-owned runtime system config. */
@Controller()
export class SystemController {
  constructor(
    private readonly config: SystemConfigStore,
    private readonly tokens: OperatorTokenService,
  ) {}

  @TsRestHandler(systemContract)
  handler() {
    return tsRestHandler(systemContract, {
      getConfig: async () => ({ status: 200, body: await this.config.read() }),
      putConfig: async ({ body, headers }) => ({
        status: 200,
        body: await this.putConfig(body, headers),
      }),
    });
  }

  /**
   * Changing the model changes what runs every agent, and the clipboard watch decides what the
   * operator's desktop collects: both operator only (401). The AI engine is NOT switched here, see the
   * aiEngineSwitch endpoint.
   */
  async putConfig(body: SystemConfig, headers: Record<string, unknown>): Promise<SystemConfig> {
    const cur = await this.config.read();
    requireOperatorTokenIf(
      body.downloadClipboardWatch !== cur.downloadClipboardWatch ||
        body.modelFamily !== cur.modelFamily ||
        body.opencodeModel !== cur.opencodeModel ||
        MODEL_TIERS.some(
          (t) => (body.opencodeTierModels?.[t] ?? "") !== (cur.opencodeTierModels?.[t] ?? ""),
        ),
      this.tokens,
      headers,
      "Changing the AI model or the clipboard watch",
    );
    // The engine switch has its own endpoint: a stale full-body PUT must never revert or cancel it.
    // Engine fields are taken fresh, right before the write, so an apply in between is not reverted.
    const latest = this.config.current();
    return this.config.write({
      ...body,
      pendingAiEngine: undefined,
      aiEngine: latest.aiEngine,
      ...(latest.pendingAiEngine ? { pendingAiEngine: latest.pendingAiEngine } : {}),
    });
  }
}
