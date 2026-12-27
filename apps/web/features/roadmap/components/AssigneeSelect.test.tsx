import { DropdownTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { AssigneeSelect } from "./AssigneeSelect";

vi.mock("../../workflows/queries", () => ({
  useWorkflowsQuery: () => ({ data: [{ id: "delivery", name: "Delivery" }] }),
}));
vi.mock("../../agents/queries", () => ({
  useAgentsQuery: () => ({ data: [{ id: "writer", name: "Writer" }] }),
}));

describe("AssigneeSelect", () => {
  it("offers Automatic, the workflows, then the agents", async () => {
    const onChange = vi.fn();
    render(<AssigneeSelect onChange={onChange} />);
    await userEvent.click(screen.getByTestId(DropdownTestId.Trigger));
    const options = screen.getAllByTestId(DropdownTestId.Option);
    expect(options.map((o) => o.textContent)).toEqual([
      "Automaticky",
      "Workflow: Delivery",
      "Agent: Writer",
    ]);
    await userEvent.click(options[2]!);
    expect(onChange).toHaveBeenCalledWith({ kind: "agent", id: "writer", name: "Writer" });
  });

  it("reports Automatic as undefined", async () => {
    const onChange = vi.fn();
    render(
      <AssigneeSelect
        onChange={onChange}
        value={{ kind: "agent", id: "writer", name: "Writer" }}
      />,
    );
    await userEvent.click(screen.getByTestId(DropdownTestId.Trigger));
    await userEvent.click(screen.getAllByTestId(DropdownTestId.Option)[0]!);
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it("still names a stored target that no longer exists", () => {
    render(
      <AssigneeSelect onChange={vi.fn()} value={{ kind: "agent", id: "gone", name: "Gone one" }} />,
    );
    expect(screen.getByTestId(DropdownTestId.Trigger)).toHaveTextContent("Gone one");
  });
});
