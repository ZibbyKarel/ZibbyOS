import { Inject, Injectable } from "@nestjs/common";
import { AGENT_ID_REGEX, type RoadmapPlan, RoadmapPlanSchema } from "@zibby/contracts";
import { EntityFileStore } from "../shared/file-storage";

/** DI token for the roadmap-plans directory. */
export const ROADMAP_PLANS_DIR = "ROADMAP_PLANS_DIR";

export class RoadmapPlanNotFoundError extends Error {
  constructor(public readonly id: string) {
    super(`Roadmap plan "${id}" not found`);
    this.name = "RoadmapPlanNotFoundError";
  }
}
export class InvalidRoadmapPlanIdError extends Error {
  constructor(public readonly id: string) {
    super(`Invalid roadmap plan id: "${id}"`);
    this.name = "InvalidRoadmapPlanIdError";
  }
}

/** One `<id>.json` per plan under `<data>/roadmap-plans/`, kept after the decision as the record. */
@Injectable()
export class RoadmapPlanStore extends EntityFileStore<RoadmapPlan> {
  protected readonly fileExt = ".json";
  protected readonly idRegex = AGENT_ID_REGEX;

  constructor(@Inject(ROADMAP_PLANS_DIR) dir: string) {
    super(dir);
  }

  async save(plan: RoadmapPlan): Promise<void> {
    await this.writeEntity(plan);
  }

  protected idOf(plan: RoadmapPlan): string {
    return plan.id;
  }

  protected serialize(plan: RoadmapPlan): string {
    return JSON.stringify(plan, null, 2);
  }

  protected tryParse(raw: string): RoadmapPlan | null {
    return this.parseJson(RoadmapPlanSchema, raw);
  }

  protected compare(a: RoadmapPlan, b: RoadmapPlan): number {
    return a.createdAt.localeCompare(b.createdAt);
  }

  protected notFound(id: string): Error {
    return new RoadmapPlanNotFoundError(id);
  }

  protected invalidId(id: string): Error {
    return new InvalidRoadmapPlanIdError(id);
  }
}
