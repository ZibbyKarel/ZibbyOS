import { fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CollectorEntry, CollectorPackage } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { CollectorPackageTestId as PkgId } from "./CollectorPackage";
import { CollectorRowTestId as RowId } from "./CollectorRow";
import { DownloadCollector, DownloadCollectorTestId as Id } from "./DownloadCollector";

const api = vi.hoisted(() => ({
  entries: [] as unknown[],
  packages: [] as unknown[],
  watch: false,
  max: 3,
  error: null as unknown,
  toBatch: vi.fn(),
  remove: vi.fn(),
  clear: vi.fn(),
  reorder: vi.fn(),
  createPackage: vi.fn(),
  patchPackage: vi.fn(),
  move: vi.fn(),
  setDestination: vi.fn(),
}));

vi.mock("../queries", () => ({
  useDownloadCollectorQuery: () => ({
    data: api.error
      ? undefined
      : {
          entries: api.entries as CollectorEntry[],
          packages: api.packages as CollectorPackage[],
          max: api.max,
        },
    isPending: false,
    isError: api.error !== null,
    error: api.error,
  }),
}));
vi.mock("../mutations", () => ({
  useCollectorToBatchMutation: () => ({ mutateAsync: api.toBatch, isPending: false }),
  useRemoveCollectorEntriesMutation: () => ({ mutate: api.remove, isPending: false }),
  useClearCollectorMutation: () => ({ mutate: api.clear, isPending: false }),
  useReorderCollectorMutation: () => ({ mutate: api.reorder, isPending: false }),
  useCreateCollectorPackageMutation: () => ({ mutate: api.createPackage, isPending: false }),
  usePatchCollectorPackageMutation: () => ({ mutate: api.patchPackage, isPending: false }),
  useMoveCollectorEntriesMutation: () => ({ mutate: api.move, isPending: false }),
  useSetCollectorDestinationMutation: () => ({ mutate: api.setDestination, isPending: false }),
}));
vi.mock("../../system", () => ({
  useSystemConfigQuery: () => ({
    data: { downloadClipboardWatch: api.watch, defaultDownloadDir: "~/Downloads" },
  }),
}));

const entry = (
  id: string,
  patch: Partial<CollectorEntry> = {},
  url = `https://webshare.cz/file/${id}/film.mkv`,
): CollectorEntry => ({
  id,
  url,
  providerId: "webshare",
  capturedAt: "2026-12-01T10:00:00.000Z",
  source: "clipboard",
  ...patch,
});

const rowOf = (id: string) => screen.getByTestId(`${RowId.Entry}-${id}`);
const pick = (id: string) => userEvent.click(within(rowOf(id)).getByRole("checkbox"));
const bodyOf = (fn: ReturnType<typeof vi.fn>) => (fn.mock.calls[0]?.[0] as { body: unknown }).body;
const dataTransfer = () => ({ setData: vi.fn(), getData: () => "", types: ["text/plain"] });
const drag = (from: HTMLElement, to: HTMLElement) => {
  const dt = dataTransfer();
  fireEvent.dragStart(from, { dataTransfer: dt });
  fireEvent.dragOver(to, { dataTransfer: dt });
  fireEvent.drop(to, { dataTransfer: dt });
};
const menu = async (trigger: string, item: string) => {
  await userEvent.click(screen.getByRole("button", { name: trigger }));
  await userEvent.click(screen.getByRole("menuitem", { name: item }));
};

beforeEach(() => {
  api.entries = [];
  api.packages = [];
  api.watch = false;
  api.max = 3;
  api.error = null;
  for (const fn of [
    api.toBatch,
    api.remove,
    api.clear,
    api.reorder,
    api.createPackage,
    api.patchPackage,
    api.move,
    api.setDestination,
  ])
    fn.mockReset();
});

describe("DownloadCollector", () => {
  it("offers the native folder picker in the desktop app", () => {
    (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop = { pickDirectory: vi.fn() };
    api.entries = [entry("a")];
    render(<DownloadCollector />);
    expect(screen.getByRole("button", { name: "Vybrat složku…" })).toBeInTheDocument();
    delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
  });

  it("renders a row as checkbox, favicon, availability, link, destination, added", () => {
    api.entries = [entry("a", { available: true })];
    render(<DownloadCollector />);
    const row = rowOf("a");
    const cells = [
      within(row).getByRole("checkbox"),
      row.querySelector('img[src="/providers/webshare.png"]'),
      screen.getByTestId(`${RowId.Availability}-a`),
      within(row).getByRole("link"),
      screen.getByTestId(`${RowId.Destination}-a`),
      within(row).getByText(/před|ago/),
    ];
    for (const [i, cell] of cells.entries()) {
      expect(cell, `cell ${i}`).toBeTruthy();
      const next = cells[i + 1];
      if (next) {
        expect(cell?.compareDocumentPosition(next)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      }
    }
    expect(row.querySelector("img")).toHaveAttribute("alt", "");
    const link = within(row).getByRole("link");
    expect(link).toHaveAttribute("href", "https://webshare.cz/file/a/film.mkv");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveTextContent("https://webshare.cz/file/a/film.mkv");
    expect(screen.getByTestId(`${RowId.Destination}-a`)).toHaveTextContent("~/Downloads");
  });

  it("labels availability: available, not available, or unknown", () => {
    api.entries = [entry("a", { available: true }), entry("b", { available: false }), entry("c")];
    render(<DownloadCollector />);
    expect(screen.getByTestId(`${RowId.Availability}-a`)).toHaveAccessibleName(
      "Soubor je dostupný",
    );
    expect(screen.getByTestId(`${RowId.Availability}-b`)).toHaveAccessibleName(
      "Soubor není dostupný",
    );
    expect(screen.getByTestId(`${RowId.Availability}-c`)).toHaveAccessibleName(
      "Dostupnost se nepodařilo ověřit",
    );
  });

  it("keeps a non-web link as text, never markup", () => {
    api.entries = [entry("b", {}, "ftp://webshare.cz/<img src=x>/")];
    render(<DownloadCollector />);
    expect(within(rowOf("b")).queryByRole("link")).not.toBeInTheDocument();
    expect(rowOf("b")).toHaveTextContent("ftp://webshare.cz/<img src=x>/");
    for (const img of document.querySelectorAll("img")) {
      expect(img.getAttribute("src")).toBe("/providers/webshare.png");
    }
  });

  it("shows a magnet by its name, never as a link or as its full text", () => {
    const url = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Big+Film";
    api.entries = [entry("m", { providerId: "torrent" }, url)];
    render(<DownloadCollector />);
    const row = within(rowOf("m"));
    expect(screen.getByTestId(`${RowId.Link}-m`)).toHaveTextContent("Big Film");
    expect(row.queryByRole("link")).not.toBeInTheDocument();
    expect(row.getByRole("checkbox")).toHaveAccessibleName("Big Film");
    expect(screen.getByTestId(`${RowId.Add}-m`)).toHaveAccessibleName(/: Big Film$/);
    expect(row.getByRole("button", { name: "Akce odkazu Big Film" })).toBeVisible();
    expect(document.body.innerHTML).not.toContain("magnet:");
  });

  it("shows the destination of a loose link, else the default", () => {
    api.entries = [entry("a", { destination: "~/Own" }), entry("c")];
    render(<DownloadCollector />);
    expect(screen.getByTestId(`${RowId.Destination}-a`)).toHaveTextContent("~/Own");
    expect(screen.getByTestId(`${RowId.Destination}-c`)).toHaveTextContent("~/Downloads");
  });

  it("a link in a package shows no folder when it equals the package's, and shows it when it differs", () => {
    api.packages = [{ id: "p", name: "Filmy", destination: "~/Movies" }];
    api.entries = [
      entry("a", { packageId: "p" }),
      entry("b", { packageId: "p", destination: "~/Movies" }),
      entry("c", { packageId: "p", destination: "~/Other" }),
    ];
    render(<DownloadCollector />);
    expect(screen.queryByTestId(`${RowId.Destination}-a`)).not.toBeInTheDocument();
    expect(screen.queryByTestId(`${RowId.Destination}-b`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`${RowId.Destination}-c`)).toHaveTextContent("~/Other");
  });

  it("+ on a row adds just that link, where it goes", async () => {
    api.entries = [entry("a"), entry("b", { destination: "~/Own" }), entry("c")];
    render(<DownloadCollector />);
    await pick("a");
    const plus = screen.getByTestId(`${RowId.Add}-b`);
    expect(plus).toHaveAccessibleName("Přidat ke stažení: https://webshare.cz/file/b/film.mkv");
    await userEvent.click(plus);
    expect(api.toBatch).toHaveBeenCalledTimes(1);
    expect(bodyOf(api.toBatch)).toEqual({ ids: ["b"], destination: "~/Own" });
    // The other pick survives.
    expect(within(rowOf("a")).getByRole("checkbox")).toBeChecked();
  });

  it("shows a hint instead of a blank tab while it is empty and the watch is off", () => {
    render(<DownloadCollector />);
    expect(screen.getByTestId(Id.Empty)).toHaveTextContent("hlídání schránky");
  });

  it("explains itself while the watch is on and nothing was caught yet", () => {
    api.watch = true;
    render(<DownloadCollector />);
    expect(screen.getByTestId(Id.Empty)).toHaveTextContent("Zkopíruj odkaz");
    expect(screen.getByTestId(Id.Root)).toHaveTextContent("aplikaci");
  });

  it("adds the selected links in displayed order, with the chosen folder", async () => {
    api.entries = [entry("a"), entry("b"), entry("c")];
    render(<DownloadCollector />);
    const add = screen.getByTestId(Id.Add);
    expect(add).toBeDisabled();
    await pick("c");
    await pick("a");
    await userEvent.type(within(screen.getByTestId(Id.Destination)).getByRole("textbox"), "~/Film");
    await userEvent.click(add);
    expect(api.toBatch).toHaveBeenCalledTimes(1);
    expect(bodyOf(api.toBatch)).toEqual({ ids: ["a", "c"], destination: "~/Film" });
  });

  it("adds a mixed selection as one batch per destination and package, in displayed order", async () => {
    api.packages = [
      { id: "p", name: "Filmy", destination: "~/Movies" },
      { id: "q", name: "Hudba" },
    ];
    api.entries = [
      entry("a", { packageId: "p", destination: "~/Movies" }),
      entry("b", { packageId: "p", destination: "~/Own" }),
      entry("c"),
      entry("d", { destination: "~/Docs" }),
      entry("e", { packageId: "q" }),
      entry("f"),
    ];
    render(<DownloadCollector />);
    await userEvent.click(within(screen.getByTestId(Id.SelectAll)).getByRole("checkbox"));
    await userEvent.type(within(screen.getByTestId(Id.Destination)).getByRole("textbox"), "~/Tb");
    await userEvent.click(screen.getByTestId(Id.Add));
    expect(api.toBatch.mock.calls.map((c) => (c[0] as { body: unknown }).body)).toEqual([
      { ids: ["a"], title: "Filmy", destination: "~/Movies" },
      { ids: ["b"], title: "Filmy", destination: "~/Own" },
      { ids: ["c", "f"], destination: "~/Tb" },
      { ids: ["d"], destination: "~/Docs" },
      { ids: ["e"], title: "Hudba", destination: "~/Tb" },
    ]);
  });

  it("stops adding at the first refused batch and says why", async () => {
    api.toBatch.mockRejectedValueOnce({ status: 422, body: { message: "no" } });
    api.entries = [entry("a", { destination: "~/A" }), entry("b", { destination: "~/B" })];
    render(<DownloadCollector />);
    await userEvent.click(within(screen.getByTestId(Id.SelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Id.Add));
    expect(api.toBatch).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId(Id.Problem)).toHaveTextContent("Server přidání odmítl");
  });

  it("groups two or more selected links into a package", async () => {
    api.entries = [entry("a"), entry("b"), entry("c")];
    render(<DownloadCollector />);
    const group = screen.getByTestId(Id.Group);
    await pick("c");
    expect(group).toBeDisabled();
    await pick("a");
    await userEvent.click(group);
    expect(bodyOf(api.createPackage)).toEqual({ ids: ["a", "c"] });
  });

  it("renders a package header with its links and renames it", async () => {
    api.packages = [{ id: "p", name: "Filmy" }];
    api.entries = [entry("a", { packageId: "p" }), entry("b", { packageId: "p" })];
    render(<DownloadCollector />);
    expect(screen.getByTestId(`${PkgId.Header}-p`)).toHaveTextContent("2 odkazy");
    await menu("Akce balíku Filmy", "Přejmenovat");
    const field = screen.getByRole("textbox", { name: "Název" });
    await userEvent.clear(field);
    await userEvent.type(field, "Seriály");
    await userEvent.click(screen.getByRole("button", { name: "Uložit" }));
    expect(api.patchPackage.mock.calls[0]?.[0]).toEqual({
      params: { id: "p" },
      body: { name: "Seriály" },
    });
  });

  it("changes a package's destination, and resets it to the default", async () => {
    api.packages = [{ id: "p", name: "Filmy", destination: "~/Movies" }];
    api.entries = [entry("a", { packageId: "p" })];
    render(<DownloadCollector />);
    await menu("Akce balíku Filmy", "Změnit cíl stahování");
    await userEvent.click(screen.getByRole("button", { name: "Použít výchozí složku" }));
    expect(api.patchPackage.mock.calls[0]?.[0]).toEqual({
      params: { id: "p" },
      body: { destination: null },
    });
  });

  it("changes the destination of one link", async () => {
    api.entries = [entry("a")];
    render(<DownloadCollector />);
    await menu("Akce odkazu https://webshare.cz/file/a/film.mkv", "Změnit cíl stahování");
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByRole("textbox"), "~/Film");
    await userEvent.click(within(dialog).getByRole("button", { name: "Uložit" }));
    expect(bodyOf(api.setDestination)).toEqual({ ids: ["a"], destination: "~/Film" });
  });

  it("removes one link from its menu", async () => {
    api.entries = [entry("a")];
    render(<DownloadCollector />);
    await menu("Akce odkazu https://webshare.cz/file/a/film.mkv", "Odebrat");
    expect(bodyOf(api.remove)).toEqual({ ids: ["a"] });
  });

  it("ungroups a package from its menu without removing its links", async () => {
    api.packages = [{ id: "p", name: "Filmy" }];
    api.entries = [entry("a"), entry("b", { packageId: "p" }), entry("c", { packageId: "p" })];
    render(<DownloadCollector />);
    await menu("Akce balíku Filmy", "Zrušit balík");
    expect(bodyOf(api.move)).toEqual({ ids: ["b", "c"], packageId: null });
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("offers the package folder as the fallback for a packaged link", async () => {
    api.packages = [{ id: "p", name: "Filmy", destination: "~/Movies" }];
    api.entries = [entry("a", { packageId: "p", destination: "~/Movies" })];
    render(<DownloadCollector />);
    await menu("Akce odkazu https://webshare.cz/file/a/film.mkv", "Změnit cíl stahování");
    await userEvent.click(screen.getByRole("button", { name: "Použít složku balíku" }));
    expect(bodyOf(api.setDestination)).toEqual({ ids: ["a"], destination: null });
  });

  it("selects all, removes the selected, and clears after a second click", async () => {
    api.entries = [entry("a"), entry("b")];
    render(<DownloadCollector />);
    await userEvent.click(within(screen.getByTestId(Id.SelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Id.Remove));
    expect(bodyOf(api.remove)).toEqual({ ids: ["a", "b"] });
    const clear = within(screen.getByTestId(Id.Clear)).getByRole("button");
    await userEvent.click(clear);
    expect(api.clear).not.toHaveBeenCalled();
    await userEvent.click(clear);
    expect(api.clear).toHaveBeenCalledTimes(1);
  });

  it("drags all selected links to the top, keeping their relative order", async () => {
    api.entries = [entry("a"), entry("b"), entry("c"), entry("d")];
    render(<DownloadCollector />);
    await pick("d");
    await pick("b");
    drag(rowOf("d"), rowOf("a"));
    expect(bodyOf(api.reorder)).toEqual({ ids: ["b", "d", "a", "c"] });
    expect(api.move).not.toHaveBeenCalled();
  });

  it("drags only the dragged link when it is not selected", async () => {
    api.entries = [entry("a"), entry("b"), entry("c")];
    render(<DownloadCollector />);
    await pick("a");
    drag(rowOf("c"), rowOf("b"));
    expect(bodyOf(api.reorder)).toEqual({ ids: ["a", "c", "b"] });
  });

  it("moves dragged links into a package dropped onto its header", () => {
    api.packages = [{ id: "p", name: "Filmy" }];
    api.entries = [entry("a"), entry("b", { packageId: "p" })];
    render(<DownloadCollector />);
    drag(rowOf("a"), screen.getByTestId(`${PkgId.Header}-p`));
    expect(bodyOf(api.move)).toEqual({ ids: ["a"], packageId: "p" });
    expect(api.reorder).not.toHaveBeenCalled();
  });

  it("joins the package of the link it is dropped before, then reorders", () => {
    api.move.mockImplementation((_vars: unknown, opts?: { onSuccess?: () => void }) =>
      opts?.onSuccess?.(),
    );
    api.packages = [{ id: "p", name: "Filmy" }];
    api.entries = [entry("a", { packageId: "p" }), entry("b", { packageId: "p" }), entry("c")];
    render(<DownloadCollector />);
    drag(rowOf("c"), rowOf("b"));
    expect(bodyOf(api.move)).toEqual({ ids: ["c"], packageId: "p" });
    expect(bodyOf(api.reorder)).toEqual({ ids: ["a", "c", "b"] });
  });

  it("leaves the package when dropped before a loose link, then reorders", () => {
    api.move.mockImplementation((_vars: unknown, opts?: { onSuccess?: () => void }) =>
      opts?.onSuccess?.(),
    );
    api.packages = [{ id: "p", name: "Filmy" }];
    api.entries = [entry("a"), entry("b", { packageId: "p" }), entry("c", { packageId: "p" })];
    render(<DownloadCollector />);
    drag(rowOf("c"), rowOf("a"));
    expect(bodyOf(api.move)).toEqual({ ids: ["c"], packageId: null });
    expect(bodyOf(api.reorder)).toEqual({ ids: ["c", "a", "b"] });
  });

  it("dragging a package header onto a link reorders the whole package", () => {
    api.packages = [{ id: "p", name: "Filmy" }];
    api.entries = [entry("a"), entry("b", { packageId: "p" }), entry("c", { packageId: "p" })];
    render(<DownloadCollector />);
    drag(screen.getByTestId(`${PkgId.Header}-p`), rowOf("a"));
    expect(bodyOf(api.reorder)).toEqual({ ids: ["b", "c", "a"] });
    expect(api.move).not.toHaveBeenCalled();
  });

  it("checking a package selects all its links, and + adds the package", async () => {
    api.packages = [{ id: "p", name: "Filmy", destination: "~/Movies" }];
    api.entries = [entry("a"), entry("b", { packageId: "p" }), entry("c", { packageId: "p" })];
    render(<DownloadCollector />);
    const header = screen.getByTestId(`${PkgId.Header}-p`);
    await userEvent.click(within(header).getByRole("checkbox"));
    expect(within(rowOf("b")).getByRole("checkbox")).toBeChecked();
    expect(within(rowOf("c")).getByRole("checkbox")).toBeChecked();
    expect(within(rowOf("a")).getByRole("checkbox")).not.toBeChecked();
    expect(within(header).getByRole("checkbox")).toBeChecked();
    await userEvent.click(screen.getByTestId(`${PkgId.Add}-p`));
    expect(bodyOf(api.toBatch)).toEqual({
      ids: ["b", "c"],
      title: "Filmy",
      destination: "~/Movies",
    });
  });

  it("two picked packages dragged together stay packages", async () => {
    api.packages = [
      { id: "p", name: "Filmy" },
      { id: "q", name: "Hudba" },
    ];
    api.entries = [
      entry("a"),
      entry("b", { packageId: "p" }),
      entry("c", { packageId: "p" }),
      entry("d", { packageId: "q" }),
      entry("e", { packageId: "q" }),
    ];
    render(<DownloadCollector />);
    await userEvent.click(within(screen.getByTestId(`${PkgId.Header}-p`)).getByRole("checkbox"));
    await userEvent.click(within(screen.getByTestId(`${PkgId.Header}-q`)).getByRole("checkbox"));
    drag(rowOf("d"), rowOf("a"));
    expect(api.move).not.toHaveBeenCalled();
    expect(bodyOf(api.reorder)).toEqual({ ids: ["b", "c", "d", "e", "a"] });
    api.reorder.mockReset();
    drag(screen.getByTestId(`${PkgId.Header}-q`), screen.getByTestId(`${PkgId.Header}-p`));
    expect(api.move).not.toHaveBeenCalled();
    expect(api.reorder).not.toHaveBeenCalled();
  });

  it("dragging two selected loose links into a package moves both into it", async () => {
    api.packages = [{ id: "p", name: "Filmy" }];
    api.entries = [entry("a"), entry("b"), entry("c", { packageId: "p" })];
    render(<DownloadCollector />);
    await pick("a");
    await pick("b");
    drag(rowOf("a"), screen.getByTestId(`${PkgId.Header}-p`));
    expect(bodyOf(api.move)).toEqual({ ids: ["a", "b"], packageId: "p" });
  });

  it("moves a link up and down from its menu, the accessible way to reorder", async () => {
    api.entries = [entry("a"), entry("b"), entry("c")];
    render(<DownloadCollector />);
    await menu("Akce odkazu https://webshare.cz/file/b/film.mkv", "Posunout nahoru");
    expect(bodyOf(api.reorder)).toEqual({ ids: ["b", "a", "c"] });
    await menu("Akce odkazu https://webshare.cz/file/b/film.mkv", "Posunout dolů");
    expect(api.reorder.mock.calls[1]?.[0]).toEqual({ body: { ids: ["a", "c", "b"] } });
    await userEvent.click(
      screen.getByRole("button", { name: "Akce odkazu https://webshare.cz/file/a/film.mkv" }),
    );
    expect(screen.getByRole("menuitem", { name: "Posunout nahoru" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("does not offer more than one batch holds", async () => {
    api.max = 500;
    api.entries = Array.from({ length: 51 }, (_, i) => entry(`e${i}`));
    render(<DownloadCollector />);
    await userEvent.click(within(screen.getByTestId(Id.SelectAll)).getByRole("checkbox"));
    expect(screen.getByTestId(Id.Add)).toBeDisabled();
    expect(screen.getByTestId(Id.Problem)).toHaveTextContent("50");
  });

  it("offers the first 50 when more are collected, so one batch can be added at a time", async () => {
    api.max = 500;
    api.entries = Array.from({ length: 60 }, (_, i) => entry(`e${i}`));
    render(<DownloadCollector />);
    await userEvent.click(screen.getByTestId(Id.SelectFirst));
    expect(screen.getByTestId(Id.Add)).toBeEnabled();
    await userEvent.click(screen.getByTestId(Id.Add));
    const ids = (bodyOf(api.toBatch) as { ids: string[] }).ids;
    expect(ids).toHaveLength(50);
    expect(ids[0]).toBe("e0");
    expect(ids[49]).toBe("e49");
  });

  it("does not offer it while one batch holds everything", () => {
    api.entries = [entry("a")];
    render(<DownloadCollector />);
    expect(screen.queryByTestId(Id.SelectFirst)).not.toBeInTheDocument();
  });

  it("shows how full the collector is, and warns once it is full", () => {
    api.entries = [entry("a"), entry("b")];
    const { unmount } = render(<DownloadCollector />);
    expect(screen.getByTestId(Id.Count)).toHaveTextContent("2 / 3");
    expect(screen.queryByTestId(Id.Full)).not.toBeInTheDocument();
    unmount();
    api.entries = [entry("a"), entry("b"), entry("c")];
    render(<DownloadCollector />);
    expect(screen.getByTestId(Id.Count)).toHaveTextContent("3 / 3");
    expect(screen.getByTestId(Id.Full)).toHaveTextContent("plný");
  });

  it("says the operator token is missing when the list is refused", () => {
    api.error = { status: 401, body: { message: "needs token" } };
    render(<DownloadCollector />);
    expect(screen.getByTestId(Id.Problem)).toHaveTextContent("Operátorský token");
  });
});
