import type { RoadmapBoardCard } from "@zibby/contracts";
import { CountGridTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "../../../test/render";
import type { BridgeWidget } from "../grid/layout";
import { BoardWidget, BoardWidgetTestId as Id } from "./BoardWidget";
import type { BridgeWidgetProps } from "./registry";

const query = vi.hoisted(() => ({
  data: undefined as unknown,
  isPending: false,
  isError: false,
  refetch: vi.fn(),
}));
vi.mock("../../roadmap/queries/useRoadmapBoardQuery", () => ({
  useRoadmapBoardQuery: () => query,
}));

const cards = (...columns: RoadmapBoardCard["column"][]) => ({
  cards: columns.map((column, i) => ({ id: `c${i}`, column })),
});

const widget: BridgeWidget = { id: "w-b", type: "board", x: 0, y: 0, w: 4, h: 4 };
const onEmptyChange = vi.fn();
const onCountChange = vi.fn();
const props: BridgeWidgetProps = {
  widget,
  adding: false,
  onEmptyChange,
  onCountChange,
  selection: null,
  onOpen: vi.fn(),
  epicClosed: {},
  onEpicToggle: vi.fn(),
};

describe("BoardWidget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    query.data = cards("needs-you", "todo", "todo", "done");
    query.isError = false;
  });

  it("shows the count of every column, needs-you first", () => {
    renderWithProviders(<BoardWidget {...props} />);
    const cells = screen.getAllByTestId(new RegExp(`^${Id.Column}-`));
    expect(cells).toHaveLength(7);
    expect(cells[0]).toHaveTextContent("Čeká na tebe1");
    expect(screen.getByTestId(`${Id.Column}-todo`)).toHaveTextContent("2");
    expect(screen.getByTestId(`${Id.Column}-done`)).toHaveTextContent("1");
    expect(screen.queryByTestId(CountGridTestId.Root)).toBeInTheDocument();
  });

  it("gives the Czech column names two columns", () => {
    renderWithProviders(<BoardWidget {...props} />);
    expect(screen.getByTestId(CountGridTestId.Root)).toHaveClass("grid-cols-2");
  });

  it("counts open tickets and reports the ones that need the operator", () => {
    renderWithProviders(<BoardWidget {...props} />);
    expect(onCountChange).toHaveBeenLastCalledWith(expect.objectContaining({ count: 3, you: 1 }));
    expect(onEmptyChange).toHaveBeenLastCalledWith(false);
  });

  it("links every cell to the board, with no second link below", () => {
    renderWithProviders(<BoardWidget {...props} />);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(7);
    for (const link of links) expect(link).toHaveAttribute("href", "/dashboard/board");
  });

  it("keeps the counts when only a refetch failed", () => {
    query.isError = true;
    renderWithProviders(<BoardWidget {...props} />);
    expect(screen.getByTestId(`${Id.Column}-todo`)).toHaveTextContent("2");
  });

  it("is empty when nothing is open", () => {
    query.data = cards("done");
    renderWithProviders(<BoardWidget {...props} />);
    expect(onEmptyChange).toHaveBeenLastCalledWith(true);
  });

  it("shows the error state with a retry", async () => {
    query.data = undefined;
    query.isError = true;
    renderWithProviders(<BoardWidget {...props} />);
    expect(onEmptyChange).toHaveBeenLastCalledWith(false);
    await userEvent.click(screen.getByRole("button", { name: "Zkusit znovu" }));
    expect(query.refetch).toHaveBeenCalled();
  });
});
