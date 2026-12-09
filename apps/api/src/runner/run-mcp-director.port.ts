/**
 * DI tokens and ports of the goal director's `zibby-run` MCP tools. They live here (a leaf file)
 * so the goal engine module can provide them and `RunMcpController` can resolve them lazily
 * through `ModuleRef` without either importing the other (the engine module is downstream of
 * the runner).
 */

/** The text a director tool answers with; `isError` makes it an MCP tool error. */
export interface DirectorToolResult {
  text: string;
  isError?: boolean;
}

/** Tool inputs as the controller's zod schemas deliver them (validated again server-side). */
export interface DirectorCriterionInput {
  id: string;
  text: string;
  verify: { kind: "judge" | "command" | "operator"; spec: string };
}

export interface DirectorFinishTurnInput {
  summary: string;
  progress: boolean;
  nextWakeAt?: string;
  question?: string;
}

/** The goal instance a registered director run acts on (resolved from the run id header). */
export interface DirectorRunRef {
  goalId: string;
  instanceKey: string;
  project: string;
  turn: number;
}

/** The handlers `RunMcpController` exposes as tools — only for a registered director run. */
export interface DirectorToolsPort {
  /** The run a header id resolves to, or `null` (fail closed: no director tools). */
  resolve(runId: string | undefined): DirectorRunRef | null;
  goalGet(run: DirectorRunRef): Promise<DirectorToolResult>;
  catalogList(): Promise<DirectorToolResult>;
  criteriaDefine(
    run: DirectorRunRef,
    criteria: DirectorCriterionInput[],
  ): Promise<DirectorToolResult>;
  ledgerWrite(run: DirectorRunRef, markdown: string): Promise<DirectorToolResult>;
  journalAppend(run: DirectorRunRef, text: string): Promise<DirectorToolResult>;
  goalAct(run: DirectorRunRef, action: unknown): Promise<DirectorToolResult>;
  getRun(
    run: DirectorRunRef,
    input: { taskId?: string; runId?: string },
  ): Promise<DirectorToolResult>;
  requestVerification(run: DirectorRunRef, criterionIds?: string[]): Promise<DirectorToolResult>;
  finishTurn(run: DirectorRunRef, input: DirectorFinishTurnInput): Promise<DirectorToolResult>;
}

/** DI token of the {@link DirectorToolsPort} (`GoalDirectorToolsService`, GoalEngineModule). */
export const GOAL_DIRECTOR_TOOLS = "GOAL_DIRECTOR_TOOLS";
