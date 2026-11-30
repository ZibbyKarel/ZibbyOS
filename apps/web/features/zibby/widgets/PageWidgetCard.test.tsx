import { fireEvent, renderWithProviders as render, screen } from "../../../test/render";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PageWidgetCard, PageWidgetCardTestId } from "./PageWidgetCard";

const openPage = vi.fn();
let chat: { openPage: typeof openPage } | null = { openPage };
vi.mock("../../chat/ChatContext", () => ({ useOptionalChat: () => chat }));
let phone = false;
vi.mock("../../../hooks/useIsPhone", () => ({ useIsPhone: () => phone }));

const widget = { kind: "page", path: "/governance/autonomy", title: "Autonomy" } as const;

describe("PageWidgetCard", () => {
  beforeEach(() => {
    phone = false;
    chat = { openPage };
    openPage.mockClear();
  });

  it("in a chat: opens the page in the side panel", () => {
    render(<PageWidgetCard widget={widget} />);
    fireEvent.click(screen.getByTestId(PageWidgetCardTestId.Open));
    expect(openPage).toHaveBeenCalledWith({ path: "/governance/autonomy", title: "Autonomy" });
    expect(screen.queryByTestId(PageWidgetCardTestId.Link)).toBeNull();
  });

  it("no chat provider: a link to the page", () => {
    chat = null;
    render(<PageWidgetCard widget={widget} />);
    expect(screen.getByTestId(PageWidgetCardTestId.Link)).toHaveAttribute(
      "href",
      "/governance/autonomy",
    );
  });

  it("phone: a link", () => {
    phone = true;
    render(<PageWidgetCard widget={widget} />);
    expect(screen.getByTestId(PageWidgetCardTestId.Link)).toBeInTheDocument();
  });

  it("title falls back to the path", () => {
    render(<PageWidgetCard widget={{ kind: "page", path: "/knowledge/brain" }} />);
    expect(screen.getAllByText("/knowledge/brain")).toHaveLength(2);
  });
});
