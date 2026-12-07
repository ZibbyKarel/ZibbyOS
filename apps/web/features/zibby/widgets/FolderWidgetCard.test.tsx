import { fireEvent, renderWithProviders as render, screen } from "../../../test/render";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FolderWidgetCard, FolderWidgetCardTestId } from "./FolderWidgetCard";

const openFolder = vi.fn();
let chat: { openFolder: typeof openFolder } | null = { openFolder };
vi.mock("../../chat/ChatContext", () => ({ useOptionalChat: () => chat }));
let phone = false;
vi.mock("../../../hooks/useIsPhone", () => ({ useIsPhone: () => phone }));

describe("FolderWidgetCard", () => {
  beforeEach(() => {
    phone = false;
    chat = { openFolder };
    openFolder.mockClear();
  });

  it("in a chat: browses the folder in the side panel", () => {
    render(<FolderWidgetCard widget={{ kind: "folder", path: "/u/proj", title: "Proj" }} />);
    fireEvent.click(screen.getByTestId(FolderWidgetCardTestId.Open));
    expect(openFolder).toHaveBeenCalledWith({ path: "/u/proj", title: "Proj" });
  });

  it("phone / no chat: only the path, title falls back to the basename", () => {
    phone = true;
    render(<FolderWidgetCard widget={{ kind: "folder", path: "/u/proj" }} />);
    expect(screen.queryByTestId(FolderWidgetCardTestId.Open)).toBeNull();
    expect(screen.getByTestId(FolderWidgetCardTestId.Root)).toHaveTextContent("proj/u/proj");
  });
});
