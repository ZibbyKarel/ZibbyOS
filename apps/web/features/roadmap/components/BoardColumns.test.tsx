import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { BoardColumns, RoadmapBoardTestId } from "./BoardColumns";

const columns = ["a", "b", "c"].map((id) => ({ id, label: id, count: 0, cards: null }));

/** jsdom has no layout: a 250px view over 100px columns, whatever the DOM says. */
function fakeLayout() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const i = [...(this.parentElement?.children ?? [])].indexOf(this);
    const scroller = this.getAttribute("data-testid") === RoadmapBoardTestId.Scroller;
    return (
      scroller ? { left: 0, right: 250 } : { left: i * 100, right: i * 100 + 100 }
    ) as DOMRect;
  });
}

describe("BoardColumns", () => {
  afterEach(() => vi.restoreAllMocks());

  it("says how many columns are cut off and scrolls to them", async () => {
    fakeLayout();
    const scrollBy = vi.fn();
    Element.prototype.scrollBy = scrollBy;
    render(<BoardColumns columns={columns} layout="scroll" />);

    expect(screen.getByTestId(RoadmapBoardTestId.MoreRight)).toHaveTextContent("1");
    expect(screen.queryByTestId(RoadmapBoardTestId.MoreLeft)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId(RoadmapBoardTestId.MoreRight));
    expect(scrollBy).toHaveBeenCalled();
  });

  it("shows no hint when every column fits", () => {
    render(<BoardColumns columns={columns} layout="scroll" />);
    expect(screen.queryByTestId(RoadmapBoardTestId.MoreRight)).not.toBeInTheDocument();
  });
});
