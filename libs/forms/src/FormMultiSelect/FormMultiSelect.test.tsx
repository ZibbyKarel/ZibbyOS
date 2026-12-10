import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DropdownTestId } from "@zibby/design-system";
import { Form } from "../Form";
import { FormMultiSelect } from "./FormMultiSelect";

type Schema = { picks: string[] };
const options = [
  { value: "a", label: "Option A" },
  { value: "b", label: "Option B" },
];

describe("FormMultiSelect", () => {
  it("submits every picked option as an array", async () => {
    const onSubmit = vi.fn();
    render(
      <Form<Schema> formOptions={{ defaultValues: { picks: ["a"] } }} onSubmit={onSubmit}>
        <FormMultiSelect<string, Schema> label="Výběr" name="picks" options={options} />
        <button type="submit">Submit</button>
      </Form>,
    );
    await userEvent.click(screen.getByTestId(DropdownTestId.Trigger));
    await userEvent.click(screen.getByText("Option B"));
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit).toHaveBeenCalledWith({ picks: ["a", "b"] }, expect.anything());
  });
});
