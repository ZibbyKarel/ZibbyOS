import type { FolderListing } from "@zibby/contracts";
import { CopyableTestId, FolderViewTestId, ZibbyPanelHeaderTestId } from "@zibby/design-system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders as render, screen, waitFor } from "../../test/render";
import { ZIBBY_PATH_MIME } from "./folderDrag";
import { ZibbyFilePanelTestId } from "./ZibbyFilePanel";
import { ZibbyFolderPanel, ZibbyFolderPanelTestId } from "./ZibbyFolderPanel";

const iso = "2026-12-01T10:00:00.000Z";
const LISTINGS: Record<string, FolderListing> = {
  "/u/proj": {
    path: "/u/proj",
    parent: "/u",
    crumbs: [
      { name: "u", path: "/u" },
      { name: "proj", path: "/u/proj" },
    ],
    entries: [
      { name: "src", path: "/u/proj/src", kind: "dir", modified: iso, openable: false },
      {
        name: "a.png",
        path: "/u/proj/a.png",
        kind: "file",
        size: 10,
        modified: iso,
        openable: true,
      },
      {
        name: "r.pdf",
        path: "/u/proj/r.pdf",
        kind: "file",
        size: 20,
        modified: iso,
        openable: false,
      },
    ],
    truncated: false,
  },
  "/u/proj/src": {
    path: "/u/proj/src",
    parent: "/u/proj",
    crumbs: [
      { name: "u", path: "/u" },
      { name: "proj", path: "/u/proj" },
      { name: "src", path: "/u/proj/src" },
    ],
    entries: [],
    truncated: false,
  },
  "/u": {
    path: "/u",
    parent: null,
    crumbs: [{ name: "u", path: "/u" }],
    entries: [{ name: "proj", path: "/u/proj", kind: "dir", modified: iso, openable: false }],
    truncated: false,
  },
};

const ops = vi.hoisted(() => ({
  rename: vi.fn(),
  paste: vi.fn(),
}));

// ts-rest needs a base URL the test env lacks: drive the hooks through react-query directly.
vi.mock("../files/queries", async (importOriginal) => {
  const { useQuery } = await import("@tanstack/react-query");
  return {
    ...(await importOriginal<typeof import("../files/queries")>()),
    useFolderQuery: (path: string | null) =>
      useQuery({
        queryKey: ["files", "folder", path],
        retry: false,
        queryFn: async () => {
          const listing = LISTINGS[path ?? ""];
          if (!listing)
            throw { status: 403, body: { message: "Cannot list this folder: hidden path" } };
          return listing;
        },
      }),
  };
});
vi.mock("../files/mutations", async (importOriginal) => {
  const { useMutation } = await import("@tanstack/react-query");
  return {
    ...(await importOriginal<typeof import("../files/mutations")>()),
    useRenameEntryMutation: () =>
      useMutation({
        mutationFn: async (vars: { body: { path: string; name: string } }) => ops.rename(vars),
      }),
    usePasteEntriesMutation: () =>
      useMutation({
        mutationFn: async (vars: { body: unknown }) => ops.paste(vars),
      }),
    useRegisterFileMutation: () =>
      useMutation({
        mutationFn: async ({ body }: { body: { path: string } }) => ({
          status: 200,
          body: { fileId: "0123456789abcdef", path: body.path },
        }),
      }),
  };
});

const props = (path = "/u/proj") => ({
  folder: { path },
  full: false,
  onToggleFull: vi.fn(),
  onClose: vi.fn(),
});

const entry = (path: string) => screen.findByTestId(`${FolderViewTestId.Entry}-${path}`);
const toolbar = (id: ZibbyFolderPanelTestId) => screen.getByTestId(id);

beforeEach(() => {
  window.localStorage.clear();
  ops.rename
    .mockReset()
    .mockResolvedValue({ status: 200, body: { path: "/u/proj/new.png", name: "new.png" } });
  ops.paste.mockReset().mockResolvedValue({ status: 200, body: { items: [] } });
});
afterEach(() => {
  delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
});

describe("ZibbyFolderPanel", () => {
  it("navigates into a folder, up, and back / forward through its history", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    expect(screen.getByTestId(ZibbyFolderPanelTestId.Back)).toBeDisabled();
    fireEvent.doubleClick(await entry("/u/proj/src"));
    expect(await screen.findByTestId(FolderViewTestId.Empty)).toBeInTheDocument();
    expect(screen.getByTestId(ZibbyFolderPanelTestId.Back)).toBeEnabled();
    fireEvent.click(screen.getByTestId(ZibbyFolderPanelTestId.Back));
    expect(await entry("/u/proj/a.png")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(ZibbyFolderPanelTestId.Forward));
    expect(await screen.findByTestId(FolderViewTestId.Empty)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(ZibbyFolderPanelTestId.Up));
    expect(await entry("/u/proj/src")).toBeInTheDocument();
    // A breadcrumb segment navigates; the root has no parent, so Up is disabled there.
    fireEvent.click(screen.getByTestId(`${ZibbyFolderPanelTestId.Crumb}-/u`));
    expect(await entry("/u/proj")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId(ZibbyFolderPanelTestId.Up)).toBeDisabled());
  });

  it("Backspace inside the listing goes up", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    fireEvent.keyDown(await entry("/u/proj/a.png"), { key: "Backspace" });
    expect(await entry("/u/proj")).toBeInTheDocument();
  });

  it("Enter opens the focused entry (a folder)", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    fireEvent.keyDown(await entry("/u/proj/src"), { key: "Enter" });
    expect(await screen.findByTestId(FolderViewTestId.Empty)).toBeInTheDocument();
  });

  it("opens an openable file inside the panel, and Back returns to the folder", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    fireEvent.doubleClick(await entry("/u/proj/a.png"));
    const img = await screen.findByTestId(ZibbyFilePanelTestId.Image);
    expect(img.getAttribute("src")).toMatch(/\/api\/files\/0123456789abcdef$/);
    fireEvent.click(screen.getByTestId(ZibbyFilePanelTestId.Back));
    expect(await entry("/u/proj/a.png")).toBeInTheDocument();
  });

  it("other files: disabled in a plain browser, opened through the desktop bridge in the app", async () => {
    const { unmount } = render(<ZibbyFolderPanel {...props()} />);
    expect(await entry("/u/proj/r.pdf")).toHaveAttribute("aria-disabled", "true");
    unmount();

    const openPath = vi.fn(async () => "");
    (window as unknown as { zibbyDesktop: unknown }).zibbyDesktop = { openPath };
    render(<ZibbyFolderPanel {...props()} />);
    const pdf = await entry("/u/proj/r.pdf");
    expect(pdf).not.toHaveAttribute("aria-disabled");
    fireEvent.doubleClick(pdf);
    expect(openPath).toHaveBeenCalledWith("/u/proj/r.pdf");
  });

  it("switches between list and icons with icon buttons and remembers it", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    await entry("/u/proj/a.png");
    expect(screen.getByTestId(FolderViewTestId.Header)).toBeInTheDocument();
    const list = screen.getByTestId(ZibbyFolderPanelTestId.ViewList);
    const icons = screen.getByTestId(ZibbyFolderPanelTestId.ViewIcons);
    expect(list).toHaveAttribute("aria-pressed", "true");
    expect(icons).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(icons);
    expect(screen.queryByTestId(FolderViewTestId.Header)).toBeNull();
    expect(icons).toHaveAttribute("aria-pressed", "true");
    expect(window.localStorage.getItem("zibby.folder.view")).toBe("icons");
  });

  it("navigation and view controls are icon-only buttons with an accessible name and title", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    await entry("/u/proj/a.png");
    for (const id of [
      ZibbyFolderPanelTestId.Back,
      ZibbyFolderPanelTestId.Forward,
      ZibbyFolderPanelTestId.Up,
      ZibbyFolderPanelTestId.ViewList,
      ZibbyFolderPanelTestId.ViewIcons,
    ]) {
      const button = toolbar(id);
      expect(button).toHaveTextContent("");
      expect(button).toHaveAccessibleName(/\S/);
      expect(button).toHaveAttribute("title", button.getAttribute("aria-label"));
    }
    expect(toolbar(ZibbyFolderPanelTestId.Up)).toHaveAccessibleName("Nahoru");
  });

  it("the header meta shows only the item count, not the path", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    await entry("/u/proj/a.png");
    const meta = screen.getByTestId(ZibbyPanelHeaderTestId.Meta);
    expect(meta).toHaveTextContent("3 položky");
    expect(meta).not.toHaveTextContent("/u/proj");
  });

  it("shows the server's refusal", async () => {
    render(<ZibbyFolderPanel {...props("/u/.ssh")} />);
    expect(await screen.findByTestId(ZibbyFolderPanelTestId.Error)).toHaveTextContent(
      "Cannot list this folder: hidden path",
    );
  });

  describe("breadcrumb", () => {
    it("every crumb but the last navigates; the last is the current page", async () => {
      render(<ZibbyFolderPanel {...props("/u/proj/src")} />);
      await screen.findByTestId(FolderViewTestId.Empty);
      expect(screen.getByTestId(`${ZibbyFolderPanelTestId.Crumb}-/u`)).toHaveRole("button");
      expect(screen.getByTestId(`${ZibbyFolderPanelTestId.Crumb}-/u/proj`)).toBeInTheDocument();
      expect(screen.queryByTestId(`${ZibbyFolderPanelTestId.Crumb}-/u/proj/src`)).toBeNull();
      expect(screen.getByText("src", { selector: "[aria-current='page']" })).toBeInTheDocument();
      fireEvent.click(screen.getByTestId(`${ZibbyFolderPanelTestId.Crumb}-/u/proj`));
      expect(await entry("/u/proj/a.png")).toBeInTheDocument();
    });

    it("a copy button puts the full absolute path on the clipboard and says so", async () => {
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      render(<ZibbyFolderPanel {...props("/u/proj/src")} />);
      await screen.findByTestId(FolderViewTestId.Empty);
      const copy = screen.getByTestId(CopyableTestId.Copy);
      expect(copy).toHaveAccessibleName("Kopírovat celou cestu");
      fireEvent.click(copy);
      expect(writeText).toHaveBeenCalledWith("/u/proj/src");
      expect(await screen.findByTestId(CopyableTestId.Status)).toHaveTextContent(
        "Cesta zkopírována",
      );
    });
  });

  describe("selection and clipboard", () => {
    it("click selects, the toolbar enables with a selection", async () => {
      render(<ZibbyFolderPanel {...props()} />);
      const a = await entry("/u/proj/a.png");
      expect(toolbar(ZibbyFolderPanelTestId.Copy)).toBeDisabled();
      expect(toolbar(ZibbyFolderPanelTestId.Rename)).toBeDisabled();
      fireEvent.click(a);
      expect(a).toHaveAttribute("aria-pressed", "true");
      expect(toolbar(ZibbyFolderPanelTestId.Copy)).toBeEnabled();
      expect(toolbar(ZibbyFolderPanelTestId.Cut)).toBeEnabled();
      expect(toolbar(ZibbyFolderPanelTestId.Rename)).toBeEnabled();
      expect(toolbar(ZibbyFolderPanelTestId.Paste)).toBeDisabled();
    });

    it("Copy then Paste copies into the shown folder", async () => {
      render(<ZibbyFolderPanel {...props()} />);
      fireEvent.click(await entry("/u/proj/a.png"));
      fireEvent.click(toolbar(ZibbyFolderPanelTestId.Copy));
      fireEvent.click(toolbar(ZibbyFolderPanelTestId.Paste));
      await waitFor(() => expect(ops.paste).toHaveBeenCalledTimes(1));
      expect(ops.paste).toHaveBeenCalledWith({
        body: { mode: "copy", sources: ["/u/proj/a.png"], destination: "/u/proj" },
      });
      // A copy stays on the clipboard — it can be pasted again.
      expect(toolbar(ZibbyFolderPanelTestId.Paste)).toBeEnabled();
    });

    it("keyboard: Ctrl+X on a selection, Ctrl+V in another folder moves and empties the clipboard", async () => {
      render(<ZibbyFolderPanel {...props()} />);
      const a = await entry("/u/proj/a.png");
      fireEvent.click(a);
      fireEvent.keyDown(a, { key: "x", ctrlKey: true });
      expect(a.className).toContain("opacity-50");
      fireEvent.doubleClick(await entry("/u/proj/src"));
      const empty = await screen.findByTestId(FolderViewTestId.Empty);
      fireEvent.keyDown(empty, { key: "v", ctrlKey: true });
      await waitFor(() => expect(ops.paste).toHaveBeenCalledTimes(1));
      expect(ops.paste).toHaveBeenCalledWith({
        body: { mode: "move", sources: ["/u/proj/a.png"], destination: "/u/proj/src" },
      });
      await waitFor(() => expect(toolbar(ZibbyFolderPanelTestId.Paste)).toBeDisabled());
    });

    it("the clipboard survives opening a file from the folder", async () => {
      render(<ZibbyFolderPanel {...props()} />);
      const a = await entry("/u/proj/a.png");
      fireEvent.click(a);
      fireEvent.click(toolbar(ZibbyFolderPanelTestId.Cut));
      fireEvent.doubleClick(a);
      fireEvent.click(await screen.findByTestId(ZibbyFilePanelTestId.Back));
      await entry("/u/proj/a.png");
      expect(toolbar(ZibbyFolderPanelTestId.Paste)).toBeEnabled();
    });

    it("context menu on a folder offers Paste into that folder", async () => {
      render(<ZibbyFolderPanel {...props()} />);
      fireEvent.click(await entry("/u/proj/a.png"));
      fireEvent.click(toolbar(ZibbyFolderPanelTestId.Copy));
      fireEvent.contextMenu(await entry("/u/proj/src"));
      fireEvent.click(screen.getByTestId(`${FolderViewTestId.MenuItem}-paste`));
      await waitFor(() => expect(ops.paste).toHaveBeenCalledTimes(1));
      expect(ops.paste).toHaveBeenCalledWith({
        body: { mode: "copy", sources: ["/u/proj/a.png"], destination: "/u/proj/src" },
      });
    });

    it("context menu on a file has no paste-into; the background menu pastes here", async () => {
      render(<ZibbyFolderPanel {...props()} />);
      fireEvent.contextMenu(await entry("/u/proj/a.png"));
      expect(screen.queryByTestId(`${FolderViewTestId.MenuItem}-paste`)).toBeNull();
      expect(screen.getByTestId(`${FolderViewTestId.MenuItem}-rename`)).toBeInTheDocument();
      fireEvent.keyDown(screen.getByTestId(FolderViewTestId.Root), { key: "Escape" });
      fireEvent.contextMenu(screen.getByTestId(FolderViewTestId.Root));
      expect(screen.getByTestId(`${FolderViewTestId.MenuItem}-paste`)).toBeDisabled();
    });

    it("shows why a paste failed", async () => {
      ops.paste.mockRejectedValue({
        status: 400,
        body: { message: "cannot put a folder into itself" },
      });
      render(<ZibbyFolderPanel {...props()} />);
      fireEvent.click(await entry("/u/proj/src"));
      fireEvent.click(toolbar(ZibbyFolderPanelTestId.Copy));
      fireEvent.click(toolbar(ZibbyFolderPanelTestId.Paste));
      expect(await screen.findByTestId(ZibbyFolderPanelTestId.OpenError)).toHaveTextContent(
        "cannot put a folder into itself",
      );
    });
  });

  describe("rename", () => {
    it("F2 edits the name inline; Enter renames through the API", async () => {
      render(<ZibbyFolderPanel {...props()} />);
      const a = await entry("/u/proj/a.png");
      fireEvent.click(a);
      fireEvent.keyDown(a, { key: "F2" });
      const input = screen.getByTestId(FolderViewTestId.RenameInput);
      expect(input).toHaveValue("a.png");
      fireEvent.change(input, { target: { value: "new.png" } });
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(ops.rename).toHaveBeenCalledTimes(1));
      expect(ops.rename).toHaveBeenCalledWith({
        body: { path: "/u/proj/a.png", name: "new.png" },
      });
      expect(screen.queryByTestId(FolderViewTestId.RenameInput)).toBeNull();
    });

    it("the toolbar button and the context menu start the same inline rename", async () => {
      render(<ZibbyFolderPanel {...props()} />);
      fireEvent.click(await entry("/u/proj/a.png"));
      fireEvent.click(toolbar(ZibbyFolderPanelTestId.Rename));
      expect(screen.getByTestId(FolderViewTestId.RenameInput)).toHaveValue("a.png");
      fireEvent.keyDown(screen.getByTestId(FolderViewTestId.RenameInput), { key: "Escape" });
      fireEvent.contextMenu(await entry("/u/proj/r.pdf"));
      fireEvent.click(screen.getByTestId(`${FolderViewTestId.MenuItem}-rename`));
      expect(screen.getByTestId(FolderViewTestId.RenameInput)).toHaveValue("r.pdf");
    });

    it("an unchanged name calls nothing; a taken name shows the conflict", async () => {
      render(<ZibbyFolderPanel {...props()} />);
      const a = await entry("/u/proj/a.png");
      fireEvent.click(a);
      fireEvent.keyDown(a, { key: "F2" });
      fireEvent.keyDown(screen.getByTestId(FolderViewTestId.RenameInput), { key: "Enter" });
      expect(ops.rename).not.toHaveBeenCalled();

      ops.rename.mockRejectedValue({ status: 409, body: { message: "exists" } });
      fireEvent.keyDown(a, { key: "F2" });
      const input = screen.getByTestId(FolderViewTestId.RenameInput);
      fireEvent.change(input, { target: { value: "r.pdf" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(await screen.findByTestId(ZibbyFolderPanelTestId.OpenError)).toHaveTextContent(
        "Položka s tímto názvem už existuje",
      );
    });
  });

  it("dragging an entry carries its path and kind under the custom type", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    const setData = vi.fn();
    fireEvent.dragStart(await entry("/u/proj/src"), { dataTransfer: { setData } });
    expect(setData).toHaveBeenCalledWith(
      ZIBBY_PATH_MIME,
      JSON.stringify([{ path: "/u/proj/src", kind: "dir" }]),
    );
  });
});
