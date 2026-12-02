import { render, screen } from "@testing-library/react";
import { Dialog, DialogTestId } from "../../Dialog/Dialog";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DropdownTestId } from "../../Dropdown/Dropdown";
import { FieldTestId } from "../Field";
import { SelectField } from "./SelectField";

const OPTIONS = [
  { value: "opus", label: "opus" },
  { value: "sonnet", label: "sonnet" },
];

describe("SelectField", () => {
  it("shows the placeholder while the single value matches no option", () => {
    render(
      <SelectField
        label="Model"
        onValueChange={vi.fn()}
        options={OPTIONS}
        placeholder="Pick one…"
        value=""
      />,
    );
    expect(screen.getByTestId(DropdownTestId.Trigger)).toHaveTextContent("Pick one…");
  });

  it("disabled makes the trigger inert", async () => {
    const user = userEvent.setup();
    render(
      <SelectField disabled label="Model" onValueChange={vi.fn()} options={OPTIONS} value="opus" />,
    );
    expect(screen.getByTestId(DropdownTestId.Trigger)).toBeDisabled();
    await user.click(screen.getByTestId(DropdownTestId.Trigger));
    expect(screen.queryByTestId(DropdownTestId.Panel)).toBeNull();
  });

  it("opens the dropdown and reports the chosen value", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <SelectField label="Model" onValueChange={onValueChange} options={OPTIONS} value="opus" />,
    );

    await user.click(screen.getByTestId(DropdownTestId.Trigger));
    const options = screen.getAllByTestId(DropdownTestId.Option);
    await user.click(options[1]!);

    expect(onValueChange).toHaveBeenCalledWith("sonnet");
  });

  it("wires the label to the trigger for an accessible name", () => {
    render(<SelectField label="Model" onValueChange={vi.fn()} options={OPTIONS} value="opus" />);
    expect(screen.getByTestId(DropdownTestId.Trigger)).toHaveAccessibleName("Model");
  });

  it("associates the error message with the trigger", () => {
    render(
      <SelectField
        error="Pick a model"
        label="Model"
        onValueChange={vi.fn()}
        options={OPTIONS}
        value="opus"
      />,
    );
    const error = screen.getByTestId(FieldTestId.Error);
    expect(error).toHaveTextContent("Pick a model");
    expect(screen.getByTestId(DropdownTestId.Trigger)).toHaveAttribute(
      "aria-describedby",
      error.id,
    );
  });

  it("supports multi mode: reports the next value set when an option is toggled", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <SelectField
        multi
        label="Models"
        onValueChange={onValueChange}
        options={OPTIONS}
        value={["opus"]}
      />,
    );
    // The multi trigger is a combobox named by its label.
    const trigger = screen.getByTestId(DropdownTestId.Trigger);
    expect(trigger).toHaveRole("combobox");
    expect(trigger).toHaveAccessibleName("Models");

    await user.click(trigger);
    await user.click(screen.getAllByTestId(DropdownTestId.Option)[1]!);
    expect(onValueChange).toHaveBeenCalledWith(["opus", "sonnet"]);
  });
});

describe("SelectField outside dismiss (todo-12)", () => {
  it("closes on a pointerdown on the dialog body without closing the dialog", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} title="T">
        <SelectField label="Model" onValueChange={vi.fn()} options={OPTIONS} value="opus" />
      </Dialog>,
    );
    await user.click(screen.getByTestId(DropdownTestId.Trigger));
    expect(screen.getByTestId(DropdownTestId.Panel)).toBeInTheDocument();
    await user.click(screen.getByTestId(DialogTestId.Body));
    expect(screen.queryByTestId(DropdownTestId.Panel)).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
