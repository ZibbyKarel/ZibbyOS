import { fireEvent, renderWithProviders as render, screen } from "../../../test/render";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileWidgetCard, FileWidgetCardTestId } from "./FileWidgetCard";

const openFile = vi.fn();
let chat: { openFile: typeof openFile } | null = { openFile };
vi.mock("../../chat/ChatContext", () => ({ useOptionalChat: () => chat }));
let phone = false;
vi.mock("../../../hooks/useIsPhone", () => ({ useIsPhone: () => phone }));

const widget = {
  kind: "file",
  fileId: "f1",
  path: "/tmp/notes/report.md",
  title: "Report",
} as const;

describe("FileWidgetCard", () => {
  beforeEach(() => {
    phone = false;
    chat = { openFile };
    openFile.mockClear();
  });

  it("in a chat: opens the file in the side panel", () => {
    render(<FileWidgetCard widget={widget} />);
    fireEvent.click(screen.getByTestId(FileWidgetCardTestId.Open));
    expect(openFile).toHaveBeenCalledWith({
      fileId: "f1",
      path: "/tmp/notes/report.md",
      title: "Report",
    });
    expect(screen.queryByTestId(FileWidgetCardTestId.Link)).toBeNull();
  });

  it("no chat provider: a link to the raw file", () => {
    chat = null;
    render(<FileWidgetCard widget={widget} />);
    const link = screen.getByTestId(FileWidgetCardTestId.Link);
    expect(link.getAttribute("href")).toMatch(/\/api\/files\/f1$/);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("phone: a link", () => {
    phone = true;
    render(<FileWidgetCard widget={widget} />);
    expect(screen.getByTestId(FileWidgetCardTestId.Link)).toBeInTheDocument();
  });

  it("title falls back to the basename", () => {
    render(
      <FileWidgetCard widget={{ kind: "file", fileId: "f1", path: "/tmp/notes/report.md" }} />,
    );
    expect(screen.getByText("report.md")).toBeInTheDocument();
    expect(screen.getByText("/tmp/notes/report.md")).toBeInTheDocument();
  });
});
