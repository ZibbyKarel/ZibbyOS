import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FolderView, type FolderViewEntry, FolderViewTestId } from "./FolderView";

const ENTRIES: FolderViewEntry[] = [
  { key: "/h/src", name: "src", kind: "dir", modified: "2 Dec" },
  { key: "/h/a.md", name: "a.md", kind: "file", size: 1229, modified: "1 Dec" },
  { key: "/h/x.bin", name: "x.bin", kind: "file", disabled: true, hint: "Desktop only" },
];

describe("FolderView", () => {
  it("list view: header + a row per entry with size and time", () => {
    render(<FolderView entries={ENTRIES} onOpen={vi.fn()} view="list" />);
    expect(screen.getByTestId(FolderViewTestId.Header)).toHaveTextContent("NameSizeModified");
    const row = screen.getByTestId(`${FolderViewTestId.Entry}-/h/a.md`);
    expect(row).toHaveRole("button");
    expect(row).toHaveTextContent("1.2 KB");
    expect(within(row).getByTestId(FolderViewTestId.Name)).toHaveTextContent("a.md");
  });

  it("icons view: tiles, no header", () => {
    render(<FolderView entries={ENTRIES} onOpen={vi.fn()} view="icons" />);
    expect(screen.queryByTestId(FolderViewTestId.Header)).toBeNull();
    expect(screen.getByTestId(`${FolderViewTestId.Entry}-/h/src`)).toHaveAccessibleName("src");
  });

  it("opens an entry on click; a disabled one stays focusable and does nothing", () => {
    const onOpen = vi.fn();
    render(<FolderView entries={ENTRIES} onOpen={onOpen} view="list" />);
    fireEvent.click(screen.getByTestId(`${FolderViewTestId.Entry}-/h/src`));
    expect(onOpen).toHaveBeenCalledWith("/h/src");
    const disabled = screen.getByTestId(`${FolderViewTestId.Entry}-/h/x.bin`);
    expect(disabled).toHaveAttribute("aria-disabled", "true");
    expect(disabled).toHaveAttribute("title", "Desktop only");
    fireEvent.click(disabled);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("Backspace and ⌘↑ inside the view go up", () => {
    const onUp = vi.fn();
    render(<FolderView entries={ENTRIES} onOpen={vi.fn()} onUp={onUp} view="list" />);
    const row = screen.getByTestId(`${FolderViewTestId.Entry}-/h/a.md`);
    fireEvent.keyDown(row, { key: "Backspace" });
    fireEvent.keyDown(row, { key: "ArrowUp", metaKey: true });
    fireEvent.keyDown(row, { key: "ArrowUp" });
    expect(onUp).toHaveBeenCalledTimes(2);
  });

  it("shows the empty text and labels the group", () => {
    render(
      <FolderView ariaLabel="proj" emptyText="Nic" entries={[]} onOpen={vi.fn()} view="icons" />,
    );
    expect(screen.getByTestId(FolderViewTestId.Empty)).toHaveTextContent("Nic");
    expect(screen.getByTestId(FolderViewTestId.Root)).toHaveAccessibleName("proj");
  });
});
