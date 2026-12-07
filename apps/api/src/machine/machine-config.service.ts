import * as os from "node:os";
import { Injectable } from "@nestjs/common";
import type { MachineConfig, MachineIdentity, UpdateMachineConfigInput } from "@zibby/contracts";
import { readAppVersion } from "../shared/app-version";
import { MachineConfigStore } from "./machine-config.store";

/**
 * Phase 76 — thin service fronting {@link MachineConfigStore} for the
 * controller. Kept separate from `MachineService` (machine ACTIONS — N5a's
 * propose/approve gate) since per-machine config is an unrelated concern with
 * its own lifecycle (no approval gate, no `ResumableRunner` registration).
 */
@Injectable()
export class MachineConfigService {
  constructor(private readonly store: MachineConfigStore) {}

  async getConfig(): Promise<MachineConfig> {
    return this.store.read();
  }

  async updateConfig(patch: UpdateMachineConfigInput): Promise<MachineConfig> {
    return this.store.write(patch);
  }

  /** todo-38 — id (generated on first call), operator-given name, hostname, app version. */
  async getIdentity(): Promise<MachineIdentity> {
    // Id first, so the read below always sees the file the id landed in.
    const id = await this.store.ensureInstanceId();
    const [config, version] = await Promise.all([this.store.read(), readAppVersion()]);
    return {
      id,
      name: config.name ?? null,
      hostname: os.hostname().replace(/\.local$/i, ""),
      ...(version ? { version } : {}),
    };
  }
}
