import { describe, expect, it } from "vitest";
import { type RunView, isMarkdownFilename, runOutputHref, runTitle } from "../run";
import { continueFromRun } from "./RunOutputView";

describe("continueFromRun", () => {
  it("hands over a workflow run only", () => {
    const run = (kind: string) => ({ kind, runId: "r1" }) as RunView;
    expect(continueFromRun(run("workflow"))).toEqual({ fromRun: "r1" });
    expect(continueFromRun(run("agent"))).toEqual({});
  });
});
