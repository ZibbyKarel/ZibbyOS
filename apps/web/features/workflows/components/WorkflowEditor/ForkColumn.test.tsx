import { renderWithProviders as render, screen } from "../../../../test/render";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { ForkColumn, ForkColumnTestId } from "./ForkColumn";
import { placeChain } from "./canvasLayout";
import type { GraphNode } from "../WorkflowDialog/workflow-graph";

const node: GraphNode = {
  id: "publish",
  type: "parallel",
  agent: "",
  produces: "joined.md",
  commands: "",
  model: "sonnet",
  thinking: "medium",
  x: 0,
  y: 0,
  branches: [
    { id: "kdp", workflow: "kdp-publish" },
    { id: "mw", workflow: "mw-publish" },
    { id: "etsy", workflow: "etsy-publish" },
  ],
};

describe("ForkColumn", () => {
  const p = placeChain([node], false);
  const view = (onSelect = vi.fn(), onToggle = vi.fn(), expanded?: ReadonlySet<string>) => {
    render(
      <ForkColumn
        branches={p.branches.get("publish")!}
        column={p.cards.get("publish")!}
        expanded={expanded}
        node={node}
        onSelect={onSelect}
        onToggle={onToggle}
        problem={false}
        selected={false}
      />,
    );
    return onSelect;
  };

  it("draws one card per branch with its id and child workflow", () => {
    view();
    expect(screen.getAllByTestId(/^fork-branch-publish-/)).toHaveLength(3);
    expect(screen.getByTestId("fork-branch-publish-mw")).toHaveTextContent("mw-publish");
  });

  it("expands the child workflow in place on a branch click", async () => {
    const onToggle = vi.fn();
    view(vi.fn(), onToggle);
    await userEvent.click(screen.getByTestId("fork-branch-publish-etsy"));
    expect(onToggle).toHaveBeenCalledWith("publish:etsy", "etsy-publish");
  });

  it("leaves an expanded branch to the canvas group", () => {
    view(vi.fn(), vi.fn(), new Set(["publish:mw"]));
    expect(screen.queryByTestId("fork-branch-publish-mw")).toBeNull();
    expect(screen.getAllByTestId(/^fork-branch-publish-/)).toHaveLength(2);
  });

  it("labels an inline branch by its agent / tool and selects the phase on click", async () => {
    const inline: GraphNode = {
      ...node,
      branches: [
        { id: "rev", type: "agent", agent: "reviewer", model: "haiku", thinking: "low" },
        { id: "lint", type: "tool", commands: ["pnpm lint"] },
        { id: "kdp", workflow: "kdp-publish" },
      ],
    };
    const ip = placeChain([inline], false);
    const onToggle = vi.fn();
    const onSelect = vi.fn();
    render(
      <ForkColumn
        branches={ip.branches.get("publish")!}
        column={ip.cards.get("publish")!}
        node={inline}
        onSelect={onSelect}
        onToggle={onToggle}
        problem={false}
        selected={false}
      />,
    );
    expect(screen.getByTestId("fork-branch-publish-rev")).toHaveTextContent("reviewer");
    expect(screen.getByTestId("fork-branch-publish-lint")).toHaveTextContent("↳ Nástroj");
    expect(screen.getByTestId("fork-branch-publish-lint")).toHaveAccessibleName(
      "Větev lint: Nástroj, vybrat fázi",
    );
    await userEvent.click(screen.getByTestId("fork-branch-publish-rev"));
    expect(onToggle).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith("publish");
  });

  it("selects the phase from the badge, which shows the branch count", async () => {
    const onSelect = view();
    const badge = screen.getByTestId(ForkColumnTestId.Badge);
    expect(badge).toHaveTextContent("×3");
    await userEvent.click(badge);
    expect(onSelect).toHaveBeenCalledWith("publish");
  });
});
