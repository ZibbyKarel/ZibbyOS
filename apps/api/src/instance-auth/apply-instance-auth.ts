import type { INestApplication } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { InstanceTokenGuard } from "./instance-token.guard";
import { InstanceTokenService } from "./instance-token.service";

/**
 * Switches the instance guard on for every route. `main.ts` and the route-coverage e2e
 * both call this, so the guard under test is the production guard.
 */
export function applyInstanceAuth(app: INestApplication): void {
  app.useGlobalGuards(new InstanceTokenGuard(app.get(InstanceTokenService), app.get(Reflector)));
}
