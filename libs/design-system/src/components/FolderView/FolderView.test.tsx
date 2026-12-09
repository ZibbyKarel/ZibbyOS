import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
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

  describe("selection mode", () => {
    const row = (key: string) => screen.getByTestId(`${FolderViewTestId.Entry}-${key}`);

    function Harness(props: Partial<Parameters<typeof FolderView>[0]> & { onOpen?: () => void }) {
      const [selected, setSelected] = useState<string[]>([]);
      return (
        <FolderView
          entries={ENTRIES}
          onOpen={props.onOpen ?? vi.fn()}
          onSelectionChange={setSelected}
          selected={selected}
          view="list"
          {...props}
        />
      );
    }

    it("click selects (does not open), double-click opens", () => {
      const onOpen = vi.fn();
      render(<Harness onOpen={onOpen} />);
      fireEvent.click(row("/h/a.md"));
      expect(row("/h/a.md")).toHaveAttribute("aria-pressed", "true");
      expect(onOpen).not.toHaveBeenCalled();
      fireEvent.doubleClick(row("/h/a.md"));
      expect(onOpen).toHaveBeenCalledWith("/h/a.md");
    });

    it("Enter opens the focused entry", () => {
      const onOpen = vi.fn();
      render(<Harness onOpen={onOpen} />);
      fireEvent.keyDown(row("/h/src"), { key: "Enter" });
      expect(onOpen).toHaveBeenCalledWith("/h/src");
    });

    it("⌘/Ctrl-click toggles, Shift-click extends a range, background click clears", () => {
      render(<Harness />);
      fireEvent.click(row("/h/src"));
      fireEvent.click(row("/h/x.bin"), { ctrlKey: true });
      expect(row("/h/src")).toHaveAttribute("aria-pressed", "true");
      expect(row("/h/a.md")).toHaveAttribute("aria-pressed", "false");
      expect(row("/h/x.bin")).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(row("/h/a.md"));
      fireEvent.click(row("/h/x.bin"), { shiftKey: true });
      expect(row("/h/a.md")).toHaveAttribute("aria-pressed", "true");
      expect(row("/h/x.bin")).toHaveAttribute("aria-pressed", "true");
      expect(row("/h/src")).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(screen.getByTestId(FolderViewTestId.Root));
      expect(row("/h/a.md")).toHaveAttribute("aria-pressed", "false");
    });

    it("arrow keys move the selection, ⌘A selects all", () => {
      render(<Harness />);
      fireEvent.click(row("/h/src"));
      fireEvent.keyDown(row("/h/src"), { key: "ArrowDown" });
      expect(row("/h/a.md")).toHaveAttribute("aria-pressed", "true");
      expect(row("/h/src")).toHaveAttribute("aria-pressed", "false");
      fireEvent.keyDown(row("/h/a.md"), { key: "a", metaKey: true });
      for (const k of ["/h/src", "/h/a.md", "/h/x.bin"]) {
        expect(row(k)).toHaveAttribute("aria-pressed", "true");
      }
    });

    it("dims cut entries", () => {
      render(<Harness cut={["/h/a.md"]} />);
      expect(row("/h/a.md").className).toContain("opacity-50");
      expect(row("/h/src").className).not.toContain("opacity-50");
    });
  });

  it("⌘/Ctrl + C / X / V and F2 call the clipboard and rename handlers", () => {
    const onCopy = vi.fn();
    const onCut = vi.fn();
    const onPaste = vi.fn();
    const onRenameRequest = vi.fn();
    render(
      <FolderView
        entries={ENTRIES}
        onCopy={onCopy}
        onCut={onCut}
        onOpen={vi.fn()}
        onPaste={onPaste}
        onRenameRequest={onRenameRequest}
        onSelectionChange={vi.fn()}
        selected={["/h/a.md"]}
        view="list"
      />,
    );
    const row = screen.getByTestId(`${FolderViewTestId.Entry}-/h/a.md`);
    fireEvent.keyDown(row, { key: "c", metaKey: true });
    fireEvent.keyDown(row, { key: "x", ctrlKey: true });
    fireEvent.keyDown(row, { key: "v", metaKey: true });
    fireEvent.keyDown(row, { key: "F2" });
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(onCut).toHaveBeenCalledTimes(1);
    expect(onPaste).toHaveBeenCalledTimes(1);
    expect(onRenameRequest).toHaveBeenCalledWith("/h/a.md");
  });

  describe("inline rename", () => {
    const setup = () => {
      const onRename = vi.fn();
      const onRenameCancel = vi.fn();
      const onUp = vi.fn();
      render(
        <FolderView
          entries={ENTRIES}
          onOpen={vi.fn()}
          onRename={onRename}
          onRenameCancel={onRenameCancel}
          onUp={onUp}
          renameLabel="New name"
          renamingKey="/h/a.md"
          view="list"
        />,
      );
      return {
        onRename,
        onRenameCancel,
        onUp,
        input: screen.getByTestId(FolderViewTestId.RenameInput),
      };
    };

    it("shows a focused field with the current name instead of the label", () => {
      const { input } = setup();
      expect(input).toHaveValue("a.md");
      expect(input).toHaveAccessibleName("New name");
      expect(input).toHaveFocus();
    });

    it("Enter commits once (the blur that follows does not commit again)", () => {
      const { input, onRename } = setup();
      fireEvent.change(input, { target: { value: "b.md" } });
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.blur(input);
      expect(onRename).toHaveBeenCalledTimes(1);
      expect(onRename).toHaveBeenCalledWith("/h/a.md", "b.md");
    });

    it("Escape cancels and Backspace stays in the field", () => {
      const { input, onRename, onRenameCancel, onUp } = setup();
      fireEvent.keyDown(input, { key: "Backspace" });
      expect(onUp).not.toHaveBeenCalled();
      fireEvent.keyDown(input, { key: "Escape" });
      fireEvent.blur(input);
      expect(onRenameCancel).toHaveBeenCalledTimes(1);
      expect(onRename).not.toHaveBeenCalled();
    });
  });

  describe("context menu", () => {
    const items = (key: string | null) =>
      key
        ? [
            { id: "copy", label: "Copy", shortcut: "⌘C" },
            { id: "paste", label: "Paste", disabled: true },
          ]
        : [{ id: "paste", label: "Paste" }];

    it("right-click selects the entry, opens the menu and reports the pick", () => {
      const onMenuSelect = vi.fn();
      const onSelectionChange = vi.fn();
      render(
        <FolderView
          entries={ENTRIES}
          menuItems={items}
          onMenuSelect={onMenuSelect}
          onOpen={vi.fn()}
          onSelectionChange={onSelectionChange}
          selected={[]}
          view="list"
        />,
      );
      fireEvent.contextMenu(screen.getByTestId(`${FolderViewTestId.Entry}-/h/a.md`));
      expect(onSelectionChange).toHaveBeenCalledWith(["/h/a.md"]);
      expect(screen.getByTestId(FolderViewTestId.Menu)).toHaveRole("menu");
      expect(screen.getByTestId(`${FolderViewTestId.MenuItem}-paste`)).toBeDisabled();
      fireEvent.click(screen.getByTestId(`${FolderViewTestId.MenuItem}-copy`));
      expect(onMenuSelect).toHaveBeenCalledWith("copy", "/h/a.md");
      expect(screen.queryByTestId(FolderViewTestId.Menu)).toBeNull();
    });

    it("right-click on the background offers the folder-level rows; Escape closes", () => {
      const onMenuSelect = vi.fn();
      render(
        <FolderView
          entries={ENTRIES}
          menuItems={items}
          onMenuSelect={onMenuSelect}
          onOpen={vi.fn()}
          view="list"
        />,
      );
      fireEvent.contextMenu(screen.getByTestId(FolderViewTestId.Root));
      fireEvent.click(screen.getByTestId(`${FolderViewTestId.MenuItem}-paste`));
      expect(onMenuSelect).toHaveBeenCalledWith("paste", null);
      fireEvent.contextMenu(screen.getByTestId(FolderViewTestId.Root));
      fireEvent.keyDown(screen.getByTestId(FolderViewTestId.Root), { key: "Escape" });
      expect(screen.queryByTestId(FolderViewTestId.Menu)).toBeNull();
    });

    it("no menu without menuItems or with an empty list", () => {
      render(<FolderView entries={ENTRIES} menuItems={() => []} onOpen={vi.fn()} view="list" />);
      fireEvent.contextMenu(screen.getByTestId(FolderViewTestId.Root));
      expect(screen.queryByTestId(FolderViewTestId.Menu)).toBeNull();
    });
  });

  describe("dragging entries out", () => {
    it("entries are draggable only with a handler; dragging a selected one carries the selection", () => {
      const onEntryDragStart = vi.fn();
      const { rerender } = render(<FolderView entries={ENTRIES} onOpen={vi.fn()} view="list" />);
      expect(screen.getByTestId(`${FolderViewTestId.Entry}-/h/a.md`)).not.toHaveAttribute(
        "draggable",
      );
      rerender(
        <FolderView
          entries={ENTRIES}
          onEntryDragStart={onEntryDragStart}
          onOpen={vi.fn()}
          onSelectionChange={vi.fn()}
          selected={["/h/src", "/h/a.md"]}
          view="list"
        />,
      );
      const a = screen.getByTestId(`${FolderViewTestId.Entry}-/h/a.md`);
      expect(a).toHaveAttribute("draggable", "true");
      const dataTransfer = { setData: vi.fn() };
      fireEvent.dragStart(a, { dataTransfer });
      expect(onEntryDragStart).toHaveBeenCalledWith(["/h/src", "/h/a.md"], dataTransfer);
      fireEvent.dragStart(screen.getByTestId(`${FolderViewTestId.Entry}-/h/x.bin`), {
        dataTransfer,
      });
      expect(onEntryDragStart).toHaveBeenLastCalledWith(["/h/x.bin"], dataTransfer);
    });
  });
});
