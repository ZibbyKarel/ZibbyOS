import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { GoalDirectorView } from "@zibby/contracts";
import { renderWithProviders as render, screen } from "../../../test/render";
import { GoalDirectorPanel, GoalDirectorTestId } from "./GoalDirectorPanel";

const verdict = vi.fn();
const addNote = vi.fn();
let data: GoalDirectorView | undefined;
let isError = false;
vi.mock("../queries", () => ({
  useGoalDirectorQuery: () => ({ data, isError }),
}));
vi.mock("../mutations", () => ({
  useSetGoalCriterionVerdictMutation: () => ({ mutate: verdict, isPending: false }),
  useAddGoalDirectorNoteMutation: () => ({ mutate: addNote, isPending: false, isError: false }),
}));

const view: GoalDirectorView = {
  criteria: [
    {
      id: "c1",
      text: "Testy zelené",
      verify: { kind: "command", spec: "pnpm test" },
      passes: true,
      evidence: "142 prošlo",
    },
    {
      id: "c2",
      text: "Vzhled schválen",
      verify: { kind: "operator", spec: "Podívej se na demo" },
      passes: false,
    },
  ],
  ledger: "## Plán\n\n- krok jedna",
  journal: [
    { ts: "2026-12-09T10:00:00.000Z", turn: 2, kind: "verify", text: "Ověřeno c1", ok: true },
    { ts: "2026-12-09T09:00:00.000Z", turn: 1, kind: "turn", text: "Začínám" },
  ],
  session: {
    turn: 2,
    turnsThisCycle: 2,
    stall: 1,
    replans: 0,
    modelLevel: 1,
    pendingOperatorNotes: [],
    lastSummary: "Hotový první krok",
  },
};

describe("GoalDirectorPanel", () => {
  beforeEach(() => {
    verdict.mockClear();
    addNote.mockClear();
    data = view;
    isError = false;
  });

  it("renders criteria with status and evidence, journal newest first, and session stats", () => {
    render(<GoalDirectorPanel goalId="g" instanceKey="_" />);
    expect(screen.getByTestId(`${GoalDirectorTestId.CriterionStatus}-c1`)).toHaveTextContent(
      "Splněno",
    );
    expect(screen.getByTestId(`${GoalDirectorTestId.CriterionStatus}-c2`)).toHaveTextContent(
      "Nesplněno",
    );
    expect(screen.getByTestId(`${GoalDirectorTestId.CriterionEvidence}-c1`)).toHaveTextContent(
      "142 prošlo",
    );
    expect(screen.getByTestId(`${GoalDirectorTestId.JournalEntry}-0`)).toHaveTextContent(
      "Ověřeno c1",
    );
    expect(screen.getByTestId(`${GoalDirectorTestId.JournalKind}-0`)).toHaveTextContent("Ověření");
    expect(screen.getByTestId(`${GoalDirectorTestId.JournalEntry}-1`)).toHaveTextContent("Začínám");
    expect(screen.getByTestId(GoalDirectorTestId.Ledger)).toHaveTextContent("krok jedna");
    expect(screen.getByTestId(GoalDirectorTestId.Session)).toHaveTextContent("Hotový první krok");
  });

  it("only operator criteria get verdict buttons, and they call the mutation", async () => {
    render(<GoalDirectorPanel goalId="g" instanceKey="_" />);
    expect(screen.queryByTestId(`${GoalDirectorTestId.Pass}-c1`)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(`${GoalDirectorTestId.Pass}-c2`));
    expect(verdict).toHaveBeenCalledWith(
      { params: { id: "g", instance: "_", criterionId: "c2" }, body: { passes: true } },
      expect.anything(),
    );
    await userEvent.click(screen.getByTestId(`${GoalDirectorTestId.Fail}-c2`));
    expect(verdict).toHaveBeenLastCalledWith(
      { params: { id: "g", instance: "_", criterionId: "c2" }, body: { passes: false } },
      expect.anything(),
    );
  });

  it("sends a trimmed note, disabled while empty", async () => {
    render(<GoalDirectorPanel goalId="g" instanceKey="p1" />);
    const send = screen.getByTestId(GoalDirectorTestId.NoteSend);
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByTestId(GoalDirectorTestId.NoteInput), "  použij staging  ");
    await userEvent.click(send);
    expect(addNote).toHaveBeenCalledWith(
      { params: { id: "g", instance: "p1" }, body: { text: "použij staging" } },
      expect.anything(),
    );
  });

  it("shows empty states and a load error", () => {
    data = { criteria: [], ledger: "", journal: [], session: { ...view.session } };
    const { unmount } = render(<GoalDirectorPanel goalId="g" instanceKey="_" />);
    expect(screen.getByTestId(GoalDirectorTestId.CriteriaEmpty)).toBeInTheDocument();
    expect(screen.getByTestId(GoalDirectorTestId.LedgerEmpty)).toBeInTheDocument();
    expect(screen.getByTestId(GoalDirectorTestId.JournalEmpty)).toBeInTheDocument();
    unmount();
    data = undefined;
    isError = true;
    render(<GoalDirectorPanel goalId="g" instanceKey="_" />);
    expect(screen.getByTestId(GoalDirectorTestId.Error)).toBeInTheDocument();
  });
});
