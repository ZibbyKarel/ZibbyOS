import { Controller } from "@nestjs/common";
import { TsRestHandler, tsRestHandler } from "@ts-rest/nest";
import { type Mandate, MandateSchema, mandateContract } from "@zibby/contracts";
import { requireOperatorTokenIf } from "../approvals/operator-token.guard";
import { OperatorTokenService } from "../approvals/operator-token.service";
import { MandateStorageService } from "./mandate.storage.service";

/**
 * Does `next` turn any effective flag on that is off in `before`? A channel flag falls back
 * to `defaults`, so dropping a `false` override under a `true` default counts as turning it on.
 */
export function mandateWidens(before: Mandate, next: Mandate): boolean {
  const ids = new Set([...Object.keys(before.channels), ...Object.keys(next.channels)]);
  return (["dispatch", "reply"] as const).some(
    (flag) =>
      (next.defaults[flag] && !before.defaults[flag]) ||
      [...ids].some(
        (id) =>
          (next.channels[id]?.[flag] ?? next.defaults[flag]) &&
          !(before.channels[id]?.[flag] ?? before.defaults[flag]),
      ),
  );
}

/**
 * The autonomy mandate endpoints. GET returns the current (seeded) mandate; PUT
 * strict-validates the body against {@link MandateSchema} and returns 422 on any
 * unknown key — the transport schema is permissive so the unknown key reaches here
 * and is rejected explicitly (Law 4: only this operator endpoint writes the
 * mandate, and it can't be widened by a smuggled field). Turning any flag on needs the
 * operator token; turning flags off stays open.
 */
@Controller()
export class MandateController {
  constructor(
    private readonly storage: MandateStorageService,
    private readonly tokens: OperatorTokenService,
  ) {}

  @TsRestHandler(mandateContract)
  handler() {
    return tsRestHandler(mandateContract, {
      getMandate: async () => ({ status: 200, body: await this.storage.read() }),

      setMandate: async ({ body, headers }) => {
        const parsed = MandateSchema.safeParse(body);
        if (!parsed.success) {
          return {
            status: 422 as const,
            body: { message: "mandate has unknown or invalid fields" },
          };
        }
        requireOperatorTokenIf(
          mandateWidens(await this.storage.read(), parsed.data),
          this.tokens,
          headers,
          "Turning a mandate flag on",
        );
        return { status: 200 as const, body: await this.storage.write(parsed.data) };
      },
    });
  }
}
