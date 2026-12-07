import { FolderViewTestId, SegmentedControlTestId } from "@zibby/design-system";
import type { FolderListing } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders as render, screen, waitFor } from "../../test/render";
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

// ts-rest needs a base URL the test env lacks: drive the two hooks through react-query directly.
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

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
});

describe("ZibbyFolderPanel", () => {
  it("navigates into a folder, up, and back / forward through its history", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    expect(screen.getByTestId(ZibbyFolderPanelTestId.Back)).toBeDisabled();
    fireEvent.click(await entry("/u/proj/src"));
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

  it("opens an openable file inside the panel, and Back returns to the folder", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    fireEvent.click(await entry("/u/proj/a.png"));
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
    fireEvent.click(pdf);
    expect(openPath).toHaveBeenCalledWith("/u/proj/r.pdf");
  });

  it("switches to the icons view and remembers it", async () => {
    render(<ZibbyFolderPanel {...props()} />);
    await entry("/u/proj/a.png");
    expect(screen.getByTestId(FolderViewTestId.Header)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`${SegmentedControlTestId.Item}-icons`));
    expect(screen.queryByTestId(FolderViewTestId.Header)).toBeNull();
    expect(window.localStorage.getItem("zibby.folder.view")).toBe("icons");
  });

  it("shows the server's refusal", async () => {
    render(<ZibbyFolderPanel {...props("/u/.ssh")} />);
    expect(await screen.findByTestId(ZibbyFolderPanelTestId.Error)).toHaveTextContent(
      "Cannot list this folder: hidden path",
    );
  });
});
