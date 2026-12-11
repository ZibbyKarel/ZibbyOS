import { LoadErrorTestId } from "../../../components/LoadError/LoadError";
import { DropdownTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, within } from "../../../test/render";
import type { BridgeWidget } from "../grid/layout";
import type { BridgeWidgetProps } from "./registry";
import { ResolveQuestionDialogTestId } from "../../teams/components/ResolveQuestionDialog";
import { TeamKbWidget, TeamKbWidgetSettings, TeamKbWidgetTestId } from "./TeamKbWidget";

const d = vi.hoisted(() => ({
  teams: [] as { id: string; name: string }[],
  digest: undefined as unknown,
  error: null as unknown,
  pending: false,
}));

vi.mock("../../teams/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../teams/queries")>()),
  useTeamsQuery: () => ({ data: d.teams }),
  useTeamKbDigestQuery: () => ({
    data: d.digest,
    error: d.error,
    isError: d.error !== null,
    isPending: d.pending,
    refetch: vi.fn(),
  }),
}));

vi.mock("../../teams/mutations", () => ({
  useResolveTeamKbQuestionMutation: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));

const widget = (scope?: BridgeWidget["scope"]): BridgeWidget => ({
  id: "w-kb",
  type: "teamKb",
  x: 0,
  y: 0,
  w: 4,
  h: 8,
  scope,
});
const setup = (over: Partial<BridgeWidgetProps> = {}): BridgeWidgetProps => ({
  widget: widget({ teamId: "devrel" }),
  adding: false,
  onEmptyChange: vi.fn(),
  onCountChange: vi.fn(),
  selection: null,
  onOpen: vi.fn(),
  epicClosed: {},
  onEpicToggle: vi.fn(),
  ...over,
});

beforeEach(() => {
  d.teams = [
    { id: "devrel", name: "DevRel" },
    { id: "sales", name: "Sales" },
  ];
  d.digest = undefined;
  d.error = null;
  d.pending = false;
});

describe("TeamKbWidget", () => {
  it("without a scope shows the pick copy and stays non-empty so it is visible", () => {
    const props = setup({ widget: widget() });
    renderWithProviders(<TeamKbWidget {...props} />);
    expect(screen.getByTestId(TeamKbWidgetTestId.Pick)).toHaveTextContent(
      "Vyber tým v nastavení widgetu.",
    );
    expect(props.onEmptyChange).toHaveBeenLastCalledWith(false);
  });

  it("settings lists teams and choosing one sets the draft scope", async () => {
    const onChange = vi.fn();
    const draft = widget();
    renderWithProviders(<TeamKbWidgetSettings draft={draft} onChange={onChange} />);
    const select = screen.getByTestId(TeamKbWidgetTestId.TeamSelect);
    await userEvent.click(within(select).getByTestId(DropdownTestId.Trigger));
    const options = screen.getAllByTestId(DropdownTestId.Option);
    expect(options.map((o) => o.textContent)).toEqual(["DevRel", "Sales"]);
    await userEvent.click(options[1] as HTMLElement);
    expect(onChange).toHaveBeenCalledWith({ ...draft, scope: { teamId: "sales" } });
  });

  it("a 404 digest shows the no-KB copy", () => {
    d.error = { status: 404 };
    renderWithProviders(<TeamKbWidget {...setup()} />);
    expect(screen.getByTestId(TeamKbWidgetTestId.NoKb)).toHaveTextContent(
      "Tým nemá znalostní bázi.",
    );
  });

  it("a non-404 error shows the error state and does not report empty", () => {
    d.error = { status: 500 };
    const props = setup();
    renderWithProviders(<TeamKbWidget {...props} />);
    expect(screen.getByTestId(LoadErrorTestId.Root)).toBeInTheDocument();
    expect(screen.queryByTestId(TeamKbWidgetTestId.NoKb)).not.toBeInTheDocument();
    expect(props.onEmptyChange).toHaveBeenLastCalledWith(false);
  });

  it("renders questions and agreements as rows that open the note sheet, with count and team name in the header", async () => {
    d.digest = {
      questions: [
        { text: "Q1", noteId: "meetings/a b.md", noteTitle: "Sync A", date: "2026-10-01" },
        { text: "Q2", noteId: "meetings/c.md", noteTitle: "Sync C" },
      ],
      decisions: [{ text: "D1", noteId: "meetings/a b.md", noteTitle: "Sync A" }],
    };
    const props = setup();
    renderWithProviders(<TeamKbWidget {...props} />);
    expect(
      within(screen.getByTestId(TeamKbWidgetTestId.Questions)).getAllByTestId(
        TeamKbWidgetTestId.Row,
      ),
    ).toHaveLength(2);
    expect(
      within(screen.getByTestId(TeamKbWidgetTestId.Decisions)).getAllByTestId(
        TeamKbWidgetTestId.Row,
      ),
    ).toHaveLength(1);
    const rows = screen.getAllByTestId(TeamKbWidgetTestId.Row);
    expect(rows).toHaveLength(3);
    await userEvent.click(rows[2]!);
    expect(props.onOpen).toHaveBeenCalledWith({
      kind: "note",
      id: "devrel:meetings/a b.md",
      widgetId: "w-kb",
      key: "w-kb:decisions:0",
      href: "/knowledge/brain?note=devrel%3Ameetings%2Fa%20b.md",
    });
    expect(props.onCountChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ count: 3, aside: undefined }),
    );
    expect(props.onEmptyChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId(TeamKbWidgetTestId.TeamSelect)).not.toBeInTheDocument();
    expect(screen.getByText("Otevřené otázky")).toBeInTheDocument();
    expect(screen.getByText("Dohody")).toBeInTheDocument();
  });

  describe("resolve action", () => {
    beforeEach(() => {
      d.digest = {
        questions: [{ text: "Who?", noteId: "m.md", noteTitle: "Sync" }],
        decisions: [{ text: "D1", noteId: "m.md", noteTitle: "Sync" }],
      };
    });

    it("renders a Resolve action only on question rows", () => {
      renderWithProviders(<TeamKbWidget {...setup()} />);
      const buttons = screen.getAllByTestId(TeamKbWidgetTestId.Resolve);
      expect(buttons).toHaveLength(1);
      expect(buttons[0]).toHaveAccessibleName("Vyřešit: Who?");
    });

    it("Resolve opens the dialog without opening the sheet", async () => {
      const props = setup();
      renderWithProviders(<TeamKbWidget {...props} />);
      await userEvent.click(screen.getByTestId(TeamKbWidgetTestId.Resolve));
      expect(screen.getByTestId(ResolveQuestionDialogTestId.Answer)).toBeInTheDocument();
      expect(props.onOpen).not.toHaveBeenCalled();
    });
  });
});
