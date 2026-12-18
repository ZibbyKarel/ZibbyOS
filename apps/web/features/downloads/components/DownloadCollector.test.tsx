import userEvent from "@testing-library/user-event";
import type { CollectorEntry } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { PROVIDERS } from "../testing/fixtures";
import { DownloadCollector, DownloadCollectorTestId as Id } from "./DownloadCollector";

const api = vi.hoisted(() => ({
  entries: [] as unknown[],
  watch: false,
  max: 3,
  error: null as unknown,
  toBatch: vi.fn(),
  remove: vi.fn(),
  clear: vi.fn(),
}));

vi.mock("../queries", () => ({
  useDownloadCollectorQuery: () => ({
    data: api.error ? undefined : { entries: api.entries as CollectorEntry[], max: api.max },
    isPending: false,
    isError: api.error !== null,
    error: api.error,
  }),
  useDownloadProvidersQuery: () => ({ data: PROVIDERS }),
}));
vi.mock("../mutations", () => ({
  useCollectorToBatchMutation: () => ({ mutate: api.toBatch, isPending: false }),
  useRemoveCollectorEntriesMutation: () => ({ mutate: api.remove, isPending: false }),
  useClearCollectorMutation: () => ({ mutate: api.clear, isPending: false }),
}));
vi.mock("../../system", () => ({
  useSystemConfigQuery: () => ({ data: { downloadClipboardWatch: api.watch } }),
}));

const entry = (id: string, url = `https://webshare.cz/file/${id}/film.mkv`): CollectorEntry => ({
  id,
  url,
  providerId: "webshare",
  capturedAt: "2026-12-01T10:00:00.000Z",
  source: "clipboard",
});

beforeEach(() => {
  api.entries = [];
  api.watch = false;
  api.max = 3;
  api.error = null;
  api.toBatch.mockReset();
  api.remove.mockReset();
  api.clear.mockReset();
});

describe("DownloadCollector", () => {
  it("offers the native folder picker in the desktop app", () => {
    (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop = { pickDirectory: vi.fn() };
    api.entries = [entry("a")];
    render(<DownloadCollector />);
    expect(screen.getByRole("button", { name: "Vybrat složku…" })).toBeInTheDocument();
    delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
  });

  it("marks each link with its provider's bundled icon, decoratively", () => {
    api.entries = [entry("a")];
    render(<DownloadCollector />);
    const row = screen.getByTestId(`${Id.Entry}-a`);
    expect(row.querySelector("img")).toHaveAttribute("src", "/providers/webshare.png");
    expect(row.querySelector("img")).toHaveAttribute("alt", "");
  });

  it("is absent while it is empty and the watch is off", () => {
    render(<DownloadCollector />);
    expect(screen.queryByTestId(Id.Root)).not.toBeInTheDocument();
  });

  it("explains itself while the watch is on and nothing was caught yet", () => {
    api.watch = true;
    render(<DownloadCollector />);
    expect(screen.getByTestId(Id.Empty)).toHaveTextContent("Zkopíruj odkaz");
    expect(screen.getByTestId(Id.Root)).toHaveTextContent("aplikaci");
  });

  it("lists the collected links with provider and time, as text", () => {
    api.entries = [entry("a"), entry("b", "https://webshare.cz/file/<img src=x>/")];
    render(<DownloadCollector />);
    const row = screen.getByTestId(`${Id.Entry}-a`);
    expect(row).toHaveTextContent("https://webshare.cz/file/a/film.mkv");
    expect(row).toHaveTextContent("Webshare.cz");
    // Only the bundled provider icons are images; the link's own `<img>` text stays text.
    for (const img of document.querySelectorAll("img")) {
      expect(img.getAttribute("src")).toBe("/providers/webshare.png");
    }
  });

  it("adds the selected links to downloads through the create flow, with the chosen folder", async () => {
    api.entries = [entry("a"), entry("b"), entry("c")];
    render(<DownloadCollector />);
    const add = screen.getByTestId(Id.Add);
    expect(add).toBeDisabled();
    await userEvent.click(within(screen.getByTestId(`${Id.Entry}-a`)).getByRole("checkbox"));
    await userEvent.click(within(screen.getByTestId(`${Id.Entry}-c`)).getByRole("checkbox"));
    await userEvent.type(within(screen.getByTestId(Id.Destination)).getByRole("textbox"), "~/Film");
    await userEvent.click(add);
    expect(api.toBatch).toHaveBeenCalledTimes(1);
    expect(api.toBatch.mock.calls[0]?.[0]).toEqual({
      body: { ids: ["a", "c"], destination: "~/Film" },
    });
  });

  it("selects all, removes the selected, and clears after a second click", async () => {
    api.entries = [entry("a"), entry("b")];
    render(<DownloadCollector />);
    await userEvent.click(within(screen.getByTestId(Id.SelectAll)).getByRole("checkbox"));
    await userEvent.click(screen.getByTestId(Id.Remove));
    expect(api.remove.mock.calls[0]?.[0]).toEqual({ body: { ids: ["a", "b"] } });
    const clear = within(screen.getByTestId(Id.Clear)).getByRole("button");
    await userEvent.click(clear);
    expect(api.clear).not.toHaveBeenCalled();
    await userEvent.click(clear);
    expect(api.clear).toHaveBeenCalledTimes(1);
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
    const ids = (api.toBatch.mock.calls[0]?.[0] as { body: { ids: string[] } }).body.ids;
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

  it("says the operator token is missing when the list is refused, only while the watch is on", () => {
    api.error = { status: 401, body: { message: "needs token" } };
    const { unmount } = render(<DownloadCollector />);
    expect(screen.queryByTestId(Id.Root)).not.toBeInTheDocument();
    unmount();
    api.watch = true;
    render(<DownloadCollector />);
    expect(screen.getByTestId(Id.Problem)).toHaveTextContent("Operátorský token");
  });
});
