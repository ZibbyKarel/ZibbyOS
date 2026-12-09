import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { renderWithProviders as render, screen } from "../../../test/render";
import { NewGoalSheet } from "./NewGoalSheet";
import { GoalFormTestId } from "./GoalForm";

vi.mock("../../projects/queries", () => ({ useProjectsQuery: () => ({ data: [] }) }));
vi.mock("../../companies/queries", () => ({ useCompaniesQuery: () => ({ data: [] }) }));

const mutate = vi.fn();
const mutation = vi.hoisted(() => ({ isError: false, error: undefined as unknown }));
vi.mock("../mutations", () => ({
  useCreateGoalMutation: () => ({ ...mutation, isPending: false, mutate }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

async function fillBasics() {
  await userEvent.type(screen.getByTestId(GoalFormTestId.Name), "Moje PR");
  await userEvent.type(screen.getByTestId(GoalFormTestId.Outcome), "Všechny PR jsou zelené.");
}

describe("NewGoalSheet", () => {
  beforeEach(() => mutate.mockClear());

  it("keeps submit disabled until name and outcome are filled", async () => {
    render(<NewGoalSheet onClose={vi.fn()} />);
    expect(screen.getByTestId(GoalFormTestId.Submit)).toBeDisabled();
    await fillBasics();
    expect(screen.getByTestId(GoalFormTestId.Submit)).toBeEnabled();
  });

  it("creates a paused one-off goal with a deadline and no cadence", async () => {
    render(<NewGoalSheet onClose={vi.fn()} />);
    await fillBasics();
    expect(screen.queryByTestId(GoalFormTestId.CadenceHour)).not.toBeInTheDocument();
    await userEvent.type(screen.getByTestId(GoalFormTestId.Deadline), "2026-12-01T10:00");
    await userEvent.click(screen.getByTestId(GoalFormTestId.Submit));
    const body = mutate.mock.calls[0]![0].body;
    expect(body).toMatchObject({ id: "moje-pr", enabled: false, scope: { kind: "none" } });
    expect(body.deadline).toBeDefined();
    expect(body).not.toHaveProperty("cadence");
  });

  it("switching to standing swaps the deadline field for cadence and drops the deadline", async () => {
    render(<NewGoalSheet onClose={vi.fn()} />);
    await fillBasics();
    await userEvent.type(screen.getByTestId(GoalFormTestId.Deadline), "2026-12-01T10:00");
    await userEvent.click(screen.getByRole("button", { name: "Stálý" }));
    expect(screen.queryByTestId(GoalFormTestId.Deadline)).not.toBeInTheDocument();
    await userEvent.type(screen.getByTestId(GoalFormTestId.CycleHours), "6");
    await userEvent.click(screen.getByTestId(GoalFormTestId.Submit));
    const body = mutate.mock.calls[0]![0].body;
    expect(body.cadence).toEqual({ every: "weekday", hour: 9 });
    expect(body.cycleHours).toBe(6);
    expect(body).not.toHaveProperty("deadline");
  });

  it("choosing the Director engine shows model and effort and creates an opus/high director goal", async () => {
    render(<NewGoalSheet onClose={vi.fn()} />);
    await fillBasics();
    expect(screen.getByText("Model plánovače")).toBeInTheDocument();
    expect(screen.queryByText("Model Directora")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Director" }));
    expect(screen.getByText("Model Directora")).toBeInTheDocument();
    expect(screen.getByText("Úsilí Directora")).toBeInTheDocument();
    expect(screen.queryByText("Model plánovače")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(GoalFormTestId.Submit));
    expect(mutate.mock.calls[0]![0].body).toMatchObject({
      engine: "director",
      director: { model: "opus", effort: "high" },
    });
  });

  it("requires a project once the scope is projects", async () => {
    render(<NewGoalSheet onClose={vi.fn()} />);
    await fillBasics();
    await userEvent.click(screen.getByRole("button", { name: "Projekty" }));
    expect(screen.getByTestId(GoalFormTestId.Submit)).toBeDisabled();
  });

  it("shows a server error above the actions", () => {
    mutation.isError = true;
    mutation.error = { body: { message: "id already exists" } };
    render(<NewGoalSheet onClose={vi.fn()} />);
    expect(screen.getByTestId(GoalFormTestId.Error)).toHaveTextContent("id already exists");
  });
});
