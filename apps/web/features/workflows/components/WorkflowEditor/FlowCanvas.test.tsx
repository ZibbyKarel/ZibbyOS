import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../../test/render";
import type { GraphNode, WorkflowGraph } from "../WorkflowDialog/workflow-graph";
import { ExpandedGroupTestId } from "./ExpandedGroup";
import { FlowCanvas } from "./FlowCanvas";
import { PhaseCardTestId } from "./PhaseCard";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const node = (id: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  type: "tool",
  agent: "",
  produces: `${id}.md`,
  commands: "echo",
  model: "sonnet",
  thinking: "medium",
  x: 0,
  y: 0,
  ...extra,
});

const graph: WorkflowGraph = {
  nodes: [node("build"), node("ship", { type: "workflow", workflow: "child" })],
  flow: [{ id: "e1", from: "build", to: "ship" }],
  rework: [],
};
const childPhases = [node("c1"), node("c2")];

const view = () =>
  render(
    <FlowCanvas
      agents={[]}
      canRedo={false}
      canUndo={false}
      editing={false}
      graph={graph}
      hasPrOutput={false}
      loopOpenId={null}
      onDrop={vi.fn()}
      onInsertAfter={vi.fn()}
      onLoopOpen={vi.fn()}
      onSelect={vi.fn()}
      onToggleCheckpoint={vi.fn()}
      problems={[]}
      redo={vi.fn()}
      selectedId={null}
      setGraph={vi.fn()}
      undo={vi.fn()}
      workflowNames={new Map([["child", "Child flow"]])}
      workflowPhases={new Map([["child", childPhases]])}
    />,
  );
const cards = () => screen.getAllByTestId(PhaseCardTestId.Root);

describe("FlowCanvas sub-workflow expand", () => {
  it("expands in place without navigating, then collapses back", async () => {
    view();
    expect(cards()).toHaveLength(2);
    await userEvent.click(cards()[1]!);
    expect(screen.getByTestId(`${ExpandedGroupTestId.Root}-ship`)).toBeInTheDocument();
    // build + the two child phases; the parent card is replaced by the group
    expect(cards()).toHaveLength(3);
    expect(push).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId(ExpandedGroupTestId.Collapse));
    expect(screen.queryByTestId(`${ExpandedGroupTestId.Root}-ship`)).toBeNull();
    expect(cards()).toHaveLength(2);
  });

  it("keeps a link to the child workflow's own page in the group header", async () => {
    view();
    await userEvent.click(cards()[1]!);
    await userEvent.click(screen.getByTestId(ExpandedGroupTestId.Open));
    expect(push).toHaveBeenCalledWith("/work/workflows/child");
  });
});
