import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, renderWithProviders, screen } from "../../../test/render";
import type { DiffFile } from "../../bridge/state/diffFiles";
import { PrChanges, PrChangesTestId, VIEWED_KEY } from "./PrChanges";

const PR = { projectId: "acme", number: 7 };
const file = (path: string, status: DiffFile["status"] = "M"): DiffFile => ({
  path,
  added: 3,
  removed: 1,
  status,
});

describe("PrChanges", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("lists the first five files with their A/M/D mark and +/− counts", () => {
    const files = [
      file("a.ts", "A"),
      file("b.ts", "D"),
      ...["c", "d", "e", "f"].map((n) => file(`${n}.ts`)),
    ];
    renderWithProviders(<PrChanges files={files} pr={PR} />);
    const rows = screen.getAllByTestId(new RegExp(`^${PrChangesTestId.Row}-`));
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent("A");
    expect(rows[0]).toHaveTextContent("+3 −1");
    expect(rows[1]).toHaveTextContent("D");
    expect(screen.queryByTestId(`${PrChangesTestId.Row}-f.ts`)).toBeNull();
    expect(screen.getByTestId(PrChangesTestId.More)).toHaveTextContent("5");
    expect(screen.getByTestId(PrChangesTestId.More)).toHaveTextContent("6");
  });

  it("shows no cut notice for five files or fewer, and the partial notice when truncated", () => {
    renderWithProviders(<PrChanges truncated files={[file("a.ts")]} pr={PR} />);
    expect(screen.queryByTestId(PrChangesTestId.More)).toBeNull();
    expect(screen.getByTestId(PrChangesTestId.Partial)).toBeInTheDocument();
  });

  it("remembers the Viewed mark per PR head", () => {
    const { unmount } = renderWithProviders(<PrChanges files={[file("src/a.ts")]} pr={PR} />);
    const box = () => screen.getByTestId(`${PrChangesTestId.Viewed}-src/a.ts`);
    expect(box()).not.toBeChecked();
    fireEvent.click(box());
    expect(box()).toBeChecked();
    unmount();

    renderWithProviders(<PrChanges files={[file("src/a.ts")]} pr={PR} />);
    expect(box()).toBeChecked();
  });

  it("keeps marks per PR in session storage", () => {
    window.sessionStorage.setItem(VIEWED_KEY, JSON.stringify({ "acme#7:src/a.ts": true }));
    renderWithProviders(<PrChanges files={[file("src/a.ts")]} pr={PR} />);
    expect(screen.getByTestId(`${PrChangesTestId.Viewed}-src/a.ts`)).toBeChecked();
    renderWithProviders(<PrChanges files={[file("src/a.ts")]} pr={{ ...PR, number: 8 }} />);
    expect(screen.getAllByTestId(`${PrChangesTestId.Viewed}-src/a.ts`)[1]).not.toBeChecked();
  });
});
