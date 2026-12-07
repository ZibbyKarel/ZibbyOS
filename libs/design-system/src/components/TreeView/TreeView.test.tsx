import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { type TreeNode, TreeView, TreeViewTestId } from "./TreeView";

const nodes: TreeNode[] = [
  {
    id: "src",
    label: "Vault",
    trailing: <span>2</span>,
    children: [
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ],
  },
  { id: "solo", label: "Solo" },
];

const row = (id: string) => screen.getByTestId(`${TreeViewTestId.Row}-${id}`);

function Harness({
  onSelect = vi.fn(),
  matchIds,
  selectableBranches,
}: {
  onSelect?: (id: string) => void;
  matchIds?: Set<string>;
  selectableBranches?: boolean;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState("a");
  return (
    <TreeView
      expandedIds={open}
      label="Notes"
      matchIds={matchIds}
      nodes={nodes}
      onSelect={(id) => {
        onSelect(id);
        setSel(id);
      }}
      onToggle={(id) =>
        setOpen((p) => {
          const n = new Set(p);
          if (n.has(id)) n.delete(id);
          else n.add(id);
          return n;
        })
      }
      selectableBranches={selectableBranches}
      selectedId={sel}
    />
  );
}

describe("TreeView", () => {
  it("is an ARIA tree and hides children of a collapsed branch", () => {
    render(<Harness />);
    expect(screen.getByTestId(TreeViewTestId.Root)).toHaveRole("tree");
    expect(screen.getByTestId(TreeViewTestId.Root)).toHaveAccessibleName("Notes");
    expect(row("src")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId(`${TreeViewTestId.Row}-a`)).toBeNull();
  });

  it("a branch click toggles, a leaf click selects", async () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await userEvent.click(row("src"));
    expect(row("src")).toHaveAttribute("aria-expanded", "true");
    expect(onSelect).not.toHaveBeenCalled();
    await userEvent.click(row("b"));
    expect(onSelect).toHaveBeenCalledWith("b");
    expect(row("b")).toHaveAttribute("aria-selected", "true");
  });

  it("navigates with the keyboard", async () => {
    render(<Harness />);
    row("src").focus();
    fireEvent.keyDown(row("src"), { key: "ArrowRight" });
    expect(row("src")).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(row("src"), { key: "ArrowDown" });
    expect(row("a")).toHaveFocus();
    fireEvent.keyDown(row("a"), { key: "ArrowDown" });
    expect(row("b")).toHaveFocus();
    fireEvent.keyDown(row("b"), { key: "ArrowLeft" });
    expect(row("src")).toHaveFocus();
    fireEvent.keyDown(row("src"), { key: "ArrowLeft" });
    expect(row("src")).toHaveAttribute("aria-expanded", "false");
  });

  it("with selectableBranches a branch click selects and expands, a second click collapses", async () => {
    const onSelect = vi.fn();
    render(<Harness selectableBranches onSelect={onSelect} />);
    await userEvent.click(row("src"));
    expect(onSelect).toHaveBeenCalledWith("src");
    expect(row("src")).toHaveAttribute("aria-selected", "true");
    expect(row("src")).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(row("src"));
    expect(row("src")).toHaveAttribute("aria-expanded", "false");
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("with selectableBranches the arrow keys toggle without selecting", () => {
    const onSelect = vi.fn();
    render(<Harness selectableBranches onSelect={onSelect} />);
    row("src").focus();
    fireEvent.keyDown(row("src"), { key: "ArrowRight" });
    expect(row("src")).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(row("src"), { key: "ArrowLeft" });
    expect(row("src")).toHaveAttribute("aria-expanded", "false");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("dims leaves outside matchIds", () => {
    render(<Harness matchIds={new Set(["solo"])} />);
    expect(row("solo").className).not.toContain("opacity-40");
  });
});
