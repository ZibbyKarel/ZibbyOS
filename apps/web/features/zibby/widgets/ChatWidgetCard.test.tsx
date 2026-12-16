import { renderWithProviders as render, screen } from "../../../test/render";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { ChatWidget } from "@zibby/contracts";
import { CHAT_WIDGET_KINDS } from "@zibby/contracts";
import { ChatWidgetCard } from "./ChatWidgetCard";

vi.mock("./RunWidgetCard", () => ({ RunWidgetCard: () => <div data-testid="run" /> }));
vi.mock("./RunsWidgetCard", () => ({ RunsWidgetCard: () => <div data-testid="runs" /> }));
vi.mock("./PrsWidgetCard", () => ({ PrsWidgetCard: () => <div data-testid="prs" /> }));
vi.mock("./IssuesWidgetCard", () => ({ IssuesWidgetCard: () => <div data-testid="issues" /> }));
vi.mock("./ApprovalsWidgetCard", () => ({
  ApprovalsWidgetCard: () => <div data-testid="approvals" />,
}));
vi.mock("./ChatApprovalWidgetCard", () => ({
  ChatApprovalWidgetCard: () => <div data-testid="approval" />,
}));
vi.mock("./BriefingWidgetCard", () => ({
  BriefingWidgetCard: () => <div data-testid="briefing" />,
}));
vi.mock("./MentionsWidgetCard", () => ({
  MentionsWidgetCard: () => <div data-testid="mentions" />,
}));
vi.mock("./ProjectStatusWidgetCard", () => ({
  ProjectStatusWidgetCard: () => <div data-testid="project-status" />,
}));
vi.mock("./PrRepliesWidgetCard", () => ({
  PrRepliesWidgetCard: () => <div data-testid="pr-replies" />,
}));
vi.mock("./TodoWidgetCard", () => ({ TodoWidgetCard: () => <div data-testid="todo" /> }));
vi.mock("./WebWidgetCard", () => ({ WebWidgetCard: () => <div data-testid="web" /> }));
vi.mock("./DownloadsWidgetCard", () => ({
  DownloadsWidgetCard: () => <div data-testid="downloads" />,
}));
vi.mock("./FileWidgetCard", () => ({ FileWidgetCard: () => <div data-testid="file" /> }));
vi.mock("./FolderWidgetCard", () => ({ FolderWidgetCard: () => <div data-testid="folder" /> }));
vi.mock("./PageWidgetCard", () => ({ PageWidgetCard: () => <div data-testid="page" /> }));
vi.mock("./CanvasWidgetCard", () => ({ CanvasWidgetCard: () => <div data-testid="canvas" /> }));
vi.mock("./CiWidgetCard", () => ({
  CiWidgetCard: (p: { onPrompt?: (t: string) => void }) => (
    <button data-testid="ci" onClick={() => p.onPrompt?.("hi")} type="button" />
  ),
}));

const widgetFor = (kind: (typeof CHAT_WIDGET_KINDS)[number]): ChatWidget =>
  kind === "run"
    ? { kind, runRef: "r1" }
    : kind === "web"
      ? { kind, url: "https://example.com" }
      : ({ kind } as ChatWidget);

describe("ChatWidgetCard", () => {
  it.each(CHAT_WIDGET_KINDS)("dispatches kind %s", (kind) => {
    render(<ChatWidgetCard widget={widgetFor(kind)} />);
    expect(screen.getByTestId(kind)).toBeInTheDocument();
  });

  // `approval` is server-pushed only, so it is not in CHAT_WIDGET_KINDS (the model cannot ask for it).
  it("dispatches the server-pushed approval kind", () => {
    render(<ChatWidgetCard widget={{ kind: "approval", approvalId: "ap1" }} />);
    expect(screen.getByTestId("approval")).toBeInTheDocument();
  });

  // `file` / `folder` / `page` are tool-emitted only, so they are not in CHAT_WIDGET_KINDS either.
  it("dispatches the tool-emitted file, folder and page kinds", () => {
    render(<ChatWidgetCard widget={{ kind: "folder", path: "/a" }} />);
    expect(screen.getByTestId("folder")).toBeInTheDocument();
    render(<ChatWidgetCard widget={{ kind: "file", fileId: "f1", path: "/a/b.md" }} />);
    expect(screen.getByTestId("file")).toBeInTheDocument();
    render(<ChatWidgetCard widget={{ kind: "page", path: "/overview" }} />);
    expect(screen.getByTestId("page")).toBeInTheDocument();
  });

  it("forwards onPrompt to the ci card", async () => {
    const onPrompt = vi.fn();
    render(<ChatWidgetCard onPrompt={onPrompt} widget={{ kind: "ci" }} />);
    await userEvent.click(screen.getByTestId("ci"));
    expect(onPrompt).toHaveBeenCalledWith("hi");
  });
});
