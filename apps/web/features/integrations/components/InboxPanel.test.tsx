import { renderWithProviders as render, screen } from "../../../test/render";
import { describe, expect, it, vi } from "vitest";
import type { ChannelItem } from "@zibby/contracts";
import { InboxPanel, InboxPanelTestId } from "./InboxPanel";

let items: ChannelItem[] = [];
vi.mock("../queries", () => ({
  useChannelItemsQuery: () => ({ data: items }),
}));

const item = (over: Partial<ChannelItem>): ChannelItem => ({
  id: "C1-100",
  integrationId: "team",
  kind: "slack",
  externalRef: { channel: "C1", ts: "100" },
  receivedAt: "2026-06-12T00:00:00.000Z",
  text: "the app crashes",
  raw: {},
  state: "new",
  ...over,
});

describe("InboxPanel", () => {
  it("renders nothing when there are no items", () => {
    items = [];
    render(<InboxPanel />);
    expect(screen.queryByTestId(InboxPanelTestId.Root)).toBeNull();
  });

  it("renders a row per item with the state chip and an approval marker", () => {
    items = [
      item({ id: "a", state: "handled" }),
      item({
        id: "b",
        state: "triaged",
        approvalId: "appr_1",
        triage: { actionable: true, tier: 3, category: "request", confidence: 0.6, reason: "x" },
      }),
    ];
    render(<InboxPanel />);
    expect(screen.getByTestId(InboxPanelTestId.Root)).toBeInTheDocument();
    expect(screen.getAllByTestId(InboxPanelTestId.Item)).toHaveLength(2);
    // The triaged item with an approval shows the "needs approval" marker (cs catalog).
    expect(screen.getByText("čeká na schválení")).toBeInTheDocument();
  });

  it("surfaces the autonomy tier of a triaged item (accountability)", () => {
    items = [
      item({
        id: "t3",
        state: "triaged",
        approvalId: "appr_1",
        triage: { actionable: true, tier: 3, category: "request", confidence: 0.6, reason: "x" },
      }),
    ];
    render(<InboxPanel />);
    expect(screen.getByText("Ručně")).toBeInTheDocument();
  });

  it("shows the handling action — dispatched for a Automat task, replied for a sent reply", () => {
    items = [
      item({
        id: "t1",
        state: "handled",
        taskId: "writer_1",
        triage: { actionable: true, tier: 1, category: "bug", confidence: 0.9, reason: "x" },
      }),
      item({
        id: "t2",
        state: "handled",
        reply: { text: "thanks", sentAt: "2026-06-12T01:00:00.000Z" },
        triage: { actionable: true, tier: 2, category: "question", confidence: 0.8, reason: "x" },
      }),
    ];
    render(<InboxPanel />);
    expect(screen.getByText("předáno")).toBeInTheDocument();
    expect(screen.getByText("odpovězeno")).toBeInTheDocument();
    expect(screen.getByText("Automat")).toBeInTheDocument();
    expect(screen.getByText("Poloautomat")).toBeInTheDocument();
  });

  it("shows VIP badge and sender prefix when item is from a VIP", () => {
    items = [item({ id: "vip1", state: "triaged", from: "alice@corp.com", vip: true })];
    render(<InboxPanel />);
    expect(screen.getByText("VIP")).toBeInTheDocument();
    expect(screen.getByText(/alice@corp\.com/)).toBeInTheDocument();
  });

  it("shows sender prefix without VIP badge for non-VIP items", () => {
    items = [item({ id: "plain1", state: "new", from: "bob@corp.com" })];
    render(<InboxPanel />);
    expect(screen.queryByText("VIP")).toBeNull();
    expect(screen.getByText(/bob@corp\.com/)).toBeInTheDocument();
  });

  describe("url (Phase 127)", () => {
    it("renders a link to the item's origin when url is present", () => {
      items = [item({ id: "u1", url: "https://github.com/acme/repo/issues/42" })];
      render(<InboxPanel />);
      const link = screen.getByTestId(InboxPanelTestId.Source);
      expect(link).toHaveAttribute("href", "https://github.com/acme/repo/issues/42");
      expect(link).toHaveAttribute("target", "_blank");
    });

    it("omits the link when url is absent", () => {
      items = [item({ id: "u2" })];
      render(<InboxPanel />);
      expect(screen.queryByTestId(InboxPanelTestId.Source)).toBeNull();
    });
  });
});
