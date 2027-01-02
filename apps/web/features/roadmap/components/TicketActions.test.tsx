import type { RoadmapItem } from "@zibby/contracts";
import { DropdownTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { CloseItemDialogTestId } from "./CloseItemDialog";
import { TicketActions, TicketActionsTestId } from "./TicketActions";

type Vars = { params: { projectId: string; itemId: string }; body: unknown };

const closeItem = vi.fn<(vars: Vars, options?: { onSuccess: () => void }) => void>();
const reopenItem = vi.fn<(vars: Vars) => void>();
const acceptItem = vi.fn<(vars: Vars) => void>();
const { hooks } = vi.hoisted(() => ({
  hooks: {
    items: [] as unknown[],
    error: null as { status: number; body: { message: string } } | null,
  },
}));

vi.mock("../mutations", () => ({
  useCloseRoadmapItemMutation: () => ({
    mutate: closeItem,
    isPending: false,
    isError: hooks.error !== null,
    error: hooks.error,
  }),
  useReopenRoadmapItemMutation: () => ({ mutate: reopenItem, isPending: false }),
  useAcceptRoadmapItemMutation: () => ({ mutate: acceptItem, isPending: false }),
}));
vi.mock("../queries", () => ({ useRoadmapItemsQuery: () => ({ data: hooks.items }) }));

function item(partial: Partial<RoadmapItem> & Pick<RoadmapItem, "id">): RoadmapItem {
  return {
    projectId: "proj-1",
    level: "task",
    name: partial.id,
    description: "",
    source: { kind: "manual" },
    attachments: [],
    dependsOn: [],
    dependsOnFromSource: [],
    lifecycle: "todo",
    runs: [],
    syncNotes: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...partial,
  };
}

/** Make the next close call answer as the API would on success. */
const rejectItemSucceeds = () =>
  closeItem.mockImplementationOnce((_vars, options) => options?.onSuccess());

const self = item({ id: "t1", name: "Self ticket" });
const other = item({ id: "t2", name: "Other ticket" });

async function openCloseDialog() {
  render(<TicketActions item={self} />);
  await userEvent.click(screen.getByTestId(TicketActionsTestId.Close));
}

async function pick(testId: CloseItemDialogTestId, option: string) {
  const field = within(screen.getByTestId(testId));
  await userEvent.click(field.getByTestId(DropdownTestId.Trigger));
  const match = screen.getAllByTestId(DropdownTestId.Option).find((o) => o.textContent === option);
  await userEvent.click(match!);
}

describe("TicketActions", () => {
  beforeEach(() => {
    closeItem.mockClear();
    reopenItem.mockClear();
    acceptItem.mockClear();
    hooks.items = [self, other];
    hooks.error = null;
  });

  it.each(["todo", "failed", "external", "enqueued"] as const)("offers Close for %s", (state) => {
    render(<TicketActions item={item({ id: "t1", lifecycle: state })} />);
    expect(screen.getByTestId(TicketActionsTestId.Close)).toBeInTheDocument();
    expect(screen.queryByTestId(TicketActionsTestId.Reopen)).not.toBeInTheDocument();
  });

  it.each(["running", "awaiting-merge", "done"] as const)("offers nothing for %s", (state) => {
    render(<TicketActions item={item({ id: "t1", lifecycle: state })} />);
    expect(screen.queryByTestId(TicketActionsTestId.Close)).not.toBeInTheDocument();
    expect(screen.queryByTestId(TicketActionsTestId.Reopen)).not.toBeInTheDocument();
  });

  it("offers Reopen for an archived item", async () => {
    render(<TicketActions item={item({ id: "t1", lifecycle: "archived" })} />);
    expect(screen.queryByTestId(TicketActionsTestId.Close)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(TicketActionsTestId.Reopen));
    expect(reopenItem.mock.calls[0]![0]).toEqual({
      params: { projectId: "proj-1", itemId: "t1" },
      body: {},
    });
  });

  it("offers Accept and Reject for triage, with the planner's advice", async () => {
    const triageRecommendation = {
      decision: "accept" as const,
      reason: "real",
      goalId: "g",
      at: "2026-07-02T00:00:00.000Z",
    };
    render(<TicketActions item={item({ id: "t1", lifecycle: "triage", triageRecommendation })} />);
    expect(screen.queryByTestId(TicketActionsTestId.Close)).not.toBeInTheDocument();
    expect(screen.getByTestId(TicketActionsTestId.Recommendation)).toBeInTheDocument();
    const params = { projectId: "proj-1", itemId: "t1" };

    await userEvent.click(screen.getByTestId(TicketActionsTestId.Accept));
    expect(acceptItem.mock.calls[0]![0]).toEqual({ params, body: {} });
    await userEvent.click(screen.getByTestId(TicketActionsTestId.Reject));
    expect(closeItem).not.toHaveBeenCalled();
    const confirm = screen.getByTestId(CloseItemDialogTestId.Confirm);
    expect(confirm).toHaveTextContent(/^(Odmítnout ticket|Reject ticket)$/);
    await userEvent.click(confirm);
    expect(closeItem.mock.calls[0]![0]).toEqual({ params, body: { resolution: "wont-do" } });
  });

  it("cancelling the reject dialog closes nothing", async () => {
    render(<TicketActions item={item({ id: "t1", lifecycle: "triage" })} />);
    await userEvent.click(screen.getByTestId(TicketActionsTestId.Reject));
    await userEvent.click(screen.getByRole("button", { name: /^(Zrušit|Cancel)$/ }));
    expect(closeItem).not.toHaveBeenCalled();
    expect(screen.queryByTestId(CloseItemDialogTestId.Confirm)).not.toBeInTheDocument();
    expect(screen.getByTestId(TicketActionsTestId.Accept)).toBeInTheDocument();
    expect(screen.getByTestId(TicketActionsTestId.Reject)).toBeInTheDocument();
  });

  it("confirms a run's requested duplicate through the filled-in close dialog", async () => {
    const requestedChange = {
      change: "duplicate" as const,
      duplicateOf: "t2",
      reason: "same",
      runId: "r1",
      taskId: "k1",
      at: "2026-07-02T00:00:00.000Z",
    };
    render(<TicketActions item={item({ id: "t1", lifecycle: "failed", requestedChange })} />);
    await userEvent.click(screen.getByTestId(TicketActionsTestId.Confirm));
    await userEvent.click(screen.getByTestId(CloseItemDialogTestId.Confirm));
    expect(closeItem.mock.calls[0]![0].body).toEqual({
      resolution: "duplicate",
      duplicateOf: "t2",
    });
  });

  it("closes as won't do", async () => {
    await openCloseDialog();
    await userEvent.click(screen.getByTestId(CloseItemDialogTestId.Confirm));
    expect(closeItem.mock.calls[0]![0]).toEqual({
      params: { projectId: "proj-1", itemId: "t1" },
      body: { resolution: "wont-do" },
    });
  });

  it("needs a ticket for a duplicate, and leaves the item itself out of the list", async () => {
    await openCloseDialog();
    await pick(CloseItemDialogTestId.Reason, "Duplicita");
    expect(screen.getByTestId(CloseItemDialogTestId.Confirm)).toBeDisabled();

    const field = within(screen.getByTestId(CloseItemDialogTestId.DuplicateOf));
    await userEvent.click(field.getByTestId(DropdownTestId.Trigger));
    const options = screen.getAllByTestId(DropdownTestId.Option);
    expect(options.map((o) => o.textContent)).toEqual(["Other ticket"]);
    await userEvent.click(options[0]!);

    await userEvent.click(screen.getByTestId(CloseItemDialogTestId.Confirm));
    expect(closeItem.mock.calls[0]![0].body).toEqual({
      resolution: "duplicate",
      duplicateOf: "t2",
    });
  });

  it("shows the API's 422 message", async () => {
    hooks.error = { status: 422, body: { message: "leads back to the item" } };
    await openCloseDialog();
    expect(screen.getByTestId(CloseItemDialogTestId.Error)).toHaveTextContent(
      "leads back to the item",
    );
  });

  it("hands the focus to the surrounding landmark once Reject removes the button", async () => {
    render(
      <main tabIndex={-1}>
        <TicketActions item={item({ id: "t3", lifecycle: "triage" })} />
      </main>,
    );
    rejectItemSucceeds();
    await userEvent.click(screen.getByTestId(TicketActionsTestId.Reject));
    await userEvent.click(screen.getByTestId(CloseItemDialogTestId.Confirm));
    expect(screen.getByRole("main")).toHaveFocus();
  });
});
