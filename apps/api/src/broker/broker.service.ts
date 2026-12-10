import { Injectable, Logger } from "@nestjs/common";
import type { ReceiptActor, ReceiptOrigin } from "@zibby/contracts";
import { AutopilotService } from "../autopilot/autopilot.service";
import { collisionResistantId } from "../shared/file-storage/file-utils";
import { ReceiptLogService } from "./receipt-log.service";

/** One action with an outside effect, as its caller describes it. */
export interface BrokerAction {
  /** The kind of action: `git.push`, `pr.open`, `pr.merge`, `message.send`. */
  verb: string;
  /** What it acts on: `origin feat/x`, `owner/repo#12`, a channel. */
  target: string;
  summary: string;
  /** `operator` = the operator acting in person (a token-guarded click); else ZIBBY. */
  actor: ReceiptActor;
  origin?: ReceiptOrigin;
  /** The mandate it runs under (a goal id, an Autopilot place), when the caller knows it. */
  mandate?: string;
  /** How to take it back, when that is known before acting. */
  undo?: string;
}

/** The broker did not let the action start. Nothing was done. */
export class BrokerRefusedError extends Error {
  constructor(reason: string) {
    super(`Refused by the broker: ${reason}`);
    this.name = "BrokerRefusedError";
  }
}

/**
 * The broker (North Star ch. 11): the one door every action with an outside effect goes
 * through. It holds the PAUSE kill switch and writes the receipts:
 *
 * 1. ZIBBY paused → a `refused` receipt and {@link BrokerRefusedError}; nothing runs. The
 *    operator acting in person is not stopped by the pause.
 * 2. An `intent` receipt is written BEFORE the action. If it cannot be written the action
 *    is refused: no receipt, no action.
 * 3. The action runs; a `done` or `failed` receipt follows. An intent without a result in
 *    the chain means the process died mid-action.
 *
 * ponytail: basics only. The callers are still gated upstream (approvals, autonomy levels);
 * the broker does not re-evaluate the gate or the budget, and agents still hold their own
 * git/gh credentials. Move those checks here once the agent side loses its credentials.
 */
@Injectable()
export class BrokerService {
  private readonly log = new Logger(BrokerService.name);

  constructor(
    private readonly receipts: ReceiptLogService,
    private readonly autopilot: AutopilotService,
  ) {}

  /**
   * Run `act` as a brokered action. `describe` may refine the result receipt once the
   * outcome is known (the PR url as target, a concrete undo recipe).
   */
  async perform<T>(
    action: BrokerAction,
    act: () => Promise<T>,
    describe?: (result: T) => { target?: string; undo?: string },
  ): Promise<T> {
    const actionId = collisionResistantId("act");
    const base = { actionId, ...action };

    if (action.actor !== "operator" && this.autopilot.isPaused()) {
      const reason = "ZIBBY is paused";
      await this.receipts
        .append({ ...base, phase: "refused", error: reason })
        .catch((error: unknown) => this.log.error(`refused receipt not written: ${String(error)}`));
      throw new BrokerRefusedError(reason);
    }

    try {
      await this.receipts.append({ ...base, phase: "intent" });
    } catch (error) {
      this.log.error(`intent receipt not written, action refused: ${String(error)}`);
      throw new BrokerRefusedError("the receipt could not be written");
    }

    let result: T;
    try {
      result = await act();
    } catch (error) {
      await this.result({
        ...base,
        phase: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    await this.result({ ...base, phase: "done", ...describe?.(result) });
    return result;
  }

  /** The result receipt: the action already happened, so a write failure is only logged. */
  private async result(input: Parameters<ReceiptLogService["append"]>[0]): Promise<void> {
    await this.receipts
      .append(input)
      .catch((error: unknown) =>
        this.log.error(`${input.phase} receipt not written (${input.verb}): ${String(error)}`),
      );
  }
}
