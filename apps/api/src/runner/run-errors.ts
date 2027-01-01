/** Thrown when a run id is unknown or unsafe — controllers map it to a 404. */
export class RunNotFoundError extends Error {
  constructor(runId: string) {
    super(`Run "${runId}" not found`);
    this.name = "RunNotFoundError";
  }
}
