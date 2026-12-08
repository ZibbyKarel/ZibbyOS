import { ZibbyPanelHeaderTestId } from "@zibby/design-system";
import { MarkdownTestId } from "@zibby/design-system";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  renderWithProviders as render,
  screen,
  waitFor,
  within,
} from "../../test/render";
import { ZibbyFilePanel, ZibbyFilePanelTestId } from "./ZibbyFilePanel";

const props = (path: string) => ({
  file: { fileId: "f1", path },
  full: false,
  onToggleFull: vi.fn(),
  onClose: vi.fn(),
});

afterEach(() => vi.unstubAllGlobals());

describe("ZibbyFilePanel", () => {
  it("shows an image from the raw-file route", () => {
    render(<ZibbyFilePanel {...props("/tmp/shot.png")} />);
    const img = screen.getByTestId(ZibbyFilePanelTestId.Image);
    expect(img.getAttribute("src")).toMatch(/\/api\/files\/f1$/);
    expect(img).toHaveAttribute("alt", "shot.png");
  });

  it("renders HTML in a fully sandboxed iframe (no scripts, no same-origin)", () => {
    render(<ZibbyFilePanel {...props("/tmp/report.html")} />);
    const frame = screen.getByTestId(ZibbyFilePanelTestId.Html);
    expect(frame).toHaveAttribute("sandbox", "");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-scripts");
    expect(frame.getAttribute("src")).toMatch(/\/api\/files\/f1$/);
  });

  it("fetches markdown text and renders it with Markdown", async () => {
    const fetchMock = vi.fn(async () => new Response("# Hello there"));
    vi.stubGlobal("fetch", fetchMock);
    render(<ZibbyFilePanel {...props("/tmp/notes.md")} />);
    const root = await screen.findByTestId(ZibbyFilePanelTestId.Markdown);
    expect(await screen.findByTestId(MarkdownTestId.Heading)).toHaveTextContent("Hello there");
    expect(root).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/files\/f1$/), {
      credentials: "include",
    });
  });

  it("escapes raw HTML in a markdown file instead of rendering it", async () => {
    const md =
      '# Doc\n\n<iframe src="https://evil.example"></iframe>\n\n<style>body{display:none}</style>';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(md)),
    );
    render(<ZibbyFilePanel {...props("/tmp/notes.md")} />);
    await screen.findByTestId(MarkdownTestId.Heading);
    const root = screen.getByTestId(ZibbyFilePanelTestId.Markdown);
    expect(root.querySelector("iframe, style")).toBeNull();
    expect(root).toHaveTextContent("<iframe");
  });

  it("fetches plain text into a code block", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"a":1}')),
    );
    render(<ZibbyFilePanel {...props("/tmp/data.json")} />);
    expect(await screen.findByTestId(ZibbyFilePanelTestId.Text)).toHaveTextContent('{"a":1}');
  });

  it("a failed fetch shows the error state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 404 })),
    );
    render(<ZibbyFilePanel {...props("/tmp/notes.md")} />);
    expect(await screen.findByTestId(ZibbyFilePanelTestId.Error)).toBeInTheDocument();
  });

  it("anything else gets a file row", () => {
    render(<ZibbyFilePanel {...props("/tmp/book.pdf")} />);
    expect(screen.getByTestId(ZibbyFilePanelTestId.Other)).toHaveTextContent("book.pdf");
  });

  it("close and expand call their handlers", () => {
    const p = props("/tmp/shot.png");
    render(<ZibbyFilePanel {...p} />);
    fireEvent.click(screen.getByTestId(ZibbyPanelHeaderTestId.Close));
    fireEvent.click(screen.getByTestId(ZibbyPanelHeaderTestId.Full));
    expect(p.onClose).toHaveBeenCalled();
    expect(p.onToggleFull).toHaveBeenCalled();
  });

  it("edit -> save PUTs the new text back and returns to the viewer", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "PUT" ? new Response("{}") : new Response("# Hello"),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<ZibbyFilePanel {...props("/tmp/notes.md")} />);
    fireEvent.click(await screen.findByTestId(ZibbyFilePanelTestId.Edit));
    const area = within(screen.getByTestId(ZibbyFilePanelTestId.Editor)).getByRole("textbox");
    fireEvent.change(area, { target: { value: "# Changed" } });
    fireEvent.click(screen.getByTestId(ZibbyFilePanelTestId.Save));
    await waitFor(() => expect(screen.queryByTestId(ZibbyFilePanelTestId.Editor)).toBeNull());
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/files\/f1$/),
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ text: "# Changed" }) }),
    );
  });

  it("cancel drops the draft without saving; images get no edit button", async () => {
    const fetchMock = vi.fn(async () => new Response("# Hello"));
    vi.stubGlobal("fetch", fetchMock);
    const { unmount } = render(<ZibbyFilePanel {...props("/tmp/notes.md")} />);
    fireEvent.click(await screen.findByTestId(ZibbyFilePanelTestId.Edit));
    fireEvent.click(screen.getByTestId(ZibbyFilePanelTestId.Cancel));
    expect(screen.queryByTestId(ZibbyFilePanelTestId.Editor)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    unmount();
    render(<ZibbyFilePanel {...props("/tmp/shot.png")} />);
    expect(screen.queryByTestId(ZibbyFilePanelTestId.Edit)).toBeNull();
  });
  it("back to folder (inside the folder panel) wins over show-in-folder", () => {
    const onBack = vi.fn();
    const onShowFolder = vi.fn();
    const { unmount } = render(
      <ZibbyFilePanel {...props("/tmp/shot.png")} onShowFolder={onShowFolder} />,
    );
    fireEvent.click(screen.getByTestId(ZibbyFilePanelTestId.ShowFolder));
    expect(onShowFolder).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId(ZibbyFilePanelTestId.Back)).toBeNull();
    unmount();
    render(
      <ZibbyFilePanel {...props("/tmp/shot.png")} onBack={onBack} onShowFolder={onShowFolder} />,
    );
    fireEvent.click(screen.getByTestId(ZibbyFilePanelTestId.Back));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId(ZibbyFilePanelTestId.ShowFolder)).toBeNull();
  });
});
