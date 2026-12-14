import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { AUTOMATION_LEVEL_RANK, autonomyContract } from "@zibby/contracts";
import { hasOperatorToken } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { AutonomyService, actionsRaise, automationRaises } from "./autonomy.service";

/**
 * Implements `autonomyContract`. Not behind `OperatorTokenGuard` as a whole: only resuming
 * and raising the mode, a level or an action (anywhere, a removed push branch included) need the operator token; pausing and lowering only tighten, so they are
 * open (the chat's `autopilot_off` tool pauses in-process).
 */
@Controller()
export class AutonomyController {
  constructor(
    private readonly autonomy: AutonomyService,
    private readonly tokens: OperatorTokenService,
  ) {}

  @TsRestHandler(autonomyContract)
  handler() {
    return tsRestHandler(autonomyContract, {
      getAutonomy: async () => ({ status: 200, body: await this.autonomy.status() }),

      setAutonomy: async ({ body: { paused, mode, automation, actions }, headers }) => {
        const operator = hasOperatorToken(this.tokens, headers);
        // Pausing and lowering only tighten, so they are open (the chat's `autopilot_off` too).
        // Resuming and raising any cell or action (manual < semi < auto) need the operator token
        // (Law 3). Checked under the service's write lock, against the state it then writes over.
        const allowed = () => {
          if (operator) return true;
          const resumes = paused === false && this.autonomy.isPaused();
          const raisesMode =
            mode !== undefined &&
            AUTOMATION_LEVEL_RANK[mode] > AUTOMATION_LEVEL_RANK[this.autonomy.mode()];
          return !(
            resumes ||
            raisesMode ||
            (!!automation && automationRaises(this.autonomy.automation(), automation)) ||
            (!!actions && actionsRaise(this.autonomy.actions(), actions))
          );
        };
        const status = await this.autonomy.set(
          { paused, mode, automation, actions },
          "operator",
          allowed,
        );
        if (!status) {
          return {
            status: 401,
            body: {
              message: "Resuming ZIBBY or raising an autonomy level requires the operator token.",
            },
          };
        }
        return { status: 200, body: status };
      },
    });
  }
}
