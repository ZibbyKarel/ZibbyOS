import { describe, expect, it } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { EntityPickerSheet, EntityPickerSheetTestId } from "./EntityPickerSheet";

const items = [
  { id: "a", label: "Alpha", href: "/teams/a" },
  { id: "b", label: "Beta", href: "/teams/b" },
];

describe("EntityPickerSheet", () => {
  it("renders the title and one link per item", () => {
    render(<EntityPickerSheet open items={items} onClose={() => undefined} title="Vyber tým" />);
    expect(screen.getByText("Vyber tým")).toBeInTheDocument();
    const links = screen.getAllByTestId(EntityPickerSheetTestId.Item);
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/teams/a", "/teams/b"]);
  });

  it("renders nothing when closed", () => {
    render(
      <EntityPickerSheet items={items} onClose={() => undefined} open={false} title="Vyber tým" />,
    );
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
  });
});
