import { type ParallelBranch, type Workflow, WorkflowSchema } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import {
  branchLabel,
  branchWorkflow,
  branchWorkflowId,
  isInlineBranch,
  parseBranchWorkflowId,
} from "./inline-branch";

const parent = (branches: unknown[]): Workflow =>
  WorkflowSchema.parse({
    id: "par",
    name: "Parent",
    instructions: "do it",
    complexity: "standard",
    phases: [{ id: "fan", type: "parallel", consumes: "in.md", produces: "out.md", branches }],
  });

const agentBranch = {
  id: "a",
  type: "agent",
  agent: "writer",
  model: "sonnet",
  thinking: "medium",
  prompt: "write",
  skills: ["s1"],
};
const toolBranch = { id: "t", type: "tool", commands: ["echo hi"] };

describe("inline branch ids", () => {
  it("round-trips", () => {
    expect(parseBranchWorkflowId(branchWorkflowId("a.b-c", 2, 1))).toEqual({
      parentId: "a.b-c",
      phaseIndex: 2,
      branchIndex: 1,
    });
    expect(parseBranchWorkflowId("plain")).toBeNull();
  });
});

describe("isInlineBranch / branchLabel", () => {
  it("classifies and labels", () => {
    expect(isInlineBranch(agentBranch as ParallelBranch)).toBe(true);
    expect(isInlineBranch(toolBranch as ParallelBranch)).toBe(true);
    expect(isInlineBranch({ id: "w", workflow: "child" })).toBe(false);
    expect(branchLabel({ id: "w", workflow: "child" })).toBe("child");
    expect(branchLabel(agentBranch as ParallelBranch)).toBe("agent writer");
    expect(branchLabel(toolBranch as ParallelBranch)).toBe("tool");
  });
});

describe("branchWorkflow", () => {
  const wf = parent([agentBranch, toolBranch]);
  it("builds a one-phase workflow for an agent branch", () => {
    const b = branchWorkflow(wf, 0, 0);
    expect(b?.id).toBe("par.branch-0-0");
    expect(b?.instructions).toBe("do it");
    expect(b?.outputs).toEqual([]);
    expect(b?.phases).toHaveLength(1);
    expect(b?.phases[0]).toMatchObject({
      id: "a",
      type: "agent",
      agent: "writer",
      consumes: "in.md",
      produces: "a.md",
      model: "sonnet",
      prompt: "write",
      skills: ["s1"],
    });
  });
  it("builds a tool branch", () => {
    expect(branchWorkflow(wf, 0, 1)?.phases[0]).toMatchObject({
      type: "tool",
      commands: ["echo hi"],
      produces: "t.md",
    });
  });
  it("returns null for workflow branch, bad indexes, non-parallel phase", () => {
    expect(branchWorkflow(parent([{ id: "w", workflow: "c" }, toolBranch]), 0, 0)).toBeNull();
    expect(branchWorkflow(wf, 0, 5)).toBeNull();
    expect(branchWorkflow(wf, 3, 0)).toBeNull();
    const plain = WorkflowSchema.parse({
      id: "p",
      instructions: "x",
      phases: [
        {
          id: "x",
          type: "agent",
          agent: "w",
          consumes: "a.md",
          produces: "b.md",
          model: "sonnet",
          thinking: "medium",
        },
      ],
    });
    expect(branchWorkflow(plain, 0, 0)).toBeNull();
  });
});
