import { createEvent, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AutopilotStatus } from "@zibby/contracts";
import {
  Button,
  StepSliderTestId,
  ZibbySectionTestId,
  ZibbyStatusMenuTestId,
} from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderAutonomy } from "../test/renderAutonomy";
import { ZibbyModeChange, ZibbyModeControl, ZibbyModeControlTestId } from "./ZibbyModeControl";
import { ZibbyModePanelTestId } from "./ZibbyModePanel";

let status: AutopilotStatus = { paused: false, mode: "manual", pendingApprovals: 3 };
let sessions: { status: string }[] = [];
let approvals: unknown[] = [];
const mutate = vi.fn();
const mutateAsync = vi.fn();
const openChat = vi.fn();

vi.mock("../../companies", () => ({
  useCompaniesQuery: () => ({ data: [{ id: "acme", name: "Acme" }] }),
}));
vi.mock("../../machine", () => ({
  useMachineConfigQuery: () => ({
    data: { cloneRoot: "/c", generatedRoot: "/g", companies: ["acme"] },
  }),
  useUpdateMachineConfigMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../approvals", () => ({ useApprovalsQuery: () => ({ data: approvals }) }));
vi.mock("../../chat/queries", () => ({ useChatSessionsQuery: () => ({ data: sessions }) }));
vi.mock("../../teams", () => ({ useTeamsQuery: () => ({ data: [] }) }));
vi.mock("../../projects", () => ({ useProjectsQuery: () => ({ data: [] }) }));
vi.mock("../queries", () => ({ useAutopilotQuery: () => ({ data: status }) }));
vi.mock("../mutations", () => ({
  useSetAutopilotMutation: () => ({ mutate, mutateAsync, isPending: false }),
}));
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("../../chat/ChatContext", () => ({
  useChat: () => ({ dockOpen: false, open: openChat, setDockOpen: vi.fn() }),
}));
vi.mock("../../zibby/live/ZibbyLiveContext", () => ({
  useZibbyLive: () => ({ phase: "closed", orbState: "ready" }),
}));
vi.mock("../../zibby/shortcut/useZibbyShortcut", () => ({
  useZibbyShortcut: () => ({ shortcut: {} }),
  useShortcutPlatform: () => "mac",
}));
vi.mock("../../zibby/shortcut/shortcut", () => ({ formatShortcut: () => ["⌥", "Space"] }));

beforeEach(() => {
  mutate.mockReset();
  mutateAsync.mockReset();
  localStorage.clear();
  openChat.mockReset();
  sessions = [];
  approvals = [];
  status = {
    paused: false,
    mode: "manual",
    pendingApprovals: 3,
    automation: {
      companies: { acme: { autoReview: "auto" } },
      teams: {},
      projects: {},
    },
  };
});

const openPanel = () => userEvent.click(screen.getByTestId(ZibbySectionTestId.StatusButton));

describe("ZibbyModeControl", () => {
  it("opens Zibby from the orb and the status popover from the status button", async () => {
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.Root)).toHaveAttribute("data-status", "paused");
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Ručně");
    await userEvent.click(screen.getByTestId(ZibbyModeControlTestId.Root));
    expect(openChat).toHaveBeenCalled();
    expect(screen.getByTestId(ZibbySectionTestId.CompanyButton)).toHaveTextContent("Acme");
    await openPanel();
    expect(screen.getByTestId(ZibbyStatusMenuTestId.Head)).toHaveTextContent("Ručně");
    expect(screen.queryByText(/schválení/)).toBeNull();
    expect(screen.getByTestId(ZibbyModePanelTestId.Levels)).toHaveTextContent("Povoleno pro: Acme");
  });

  it("says Čeká na mě while an approval is pending, Pracuje while a chat runs", () => {
    sessions = [{ status: "running" }];
    const { unmount } = renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Pracuje");
    unmount();
    approvals = [{ id: "a1" }];
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Čeká na mě");
  });

  it("never says Zibby runs: the all-manual default reads Ručně", () => {
    status = { paused: false, mode: "manual", pendingApprovals: 0 };
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Ručně");
    expect(screen.queryByText(/Běží/)).toBeNull();
    expect(screen.getByTestId(ZibbySectionTestId.Root)).toHaveAttribute("data-status", "paused");
  });

  it("shows Poloautomat when ZIBBY's mode is semi", () => {
    status = { paused: false, mode: "semi", pendingApprovals: 0 };
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Poloautomat");
  });

  it("the table never changes the pill: companies with cells under mode manual still read Ručně", () => {
    status = {
      ...status,
      automation: { companies: { acme: { autoReview: "auto" } }, teams: {}, projects: {} },
    };
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Ručně");
  });

  it("has no resume button while autonomy is active", async () => {
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    expect(screen.queryByTestId(ZibbyModePanelTestId.Resume)).toBeNull();
  });

  it("paused: reads Autonomie pozastavena, offers Resume (PUT paused:false), no link to the page for it", async () => {
    status = { paused: true, mode: "manual", pendingApprovals: 0 };
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent(
      "Autonomie pozastavena",
    );
    await openPanel();
    expect(screen.getByTestId(ZibbyModePanelTestId.Levels)).toHaveTextContent(
      "Nikde nic nepovoleno",
    );
    await userEvent.click(screen.getByTestId(ZibbyModePanelTestId.Resume));
    expect(mutate.mock.calls[0]?.[0]).toEqual({ body: { paused: false } });
    expect(push).not.toHaveBeenCalled();
  });

  it("resume without a stored token: 401 shows the token field, saving it retries the resume", async () => {
    status = { paused: true, mode: "manual", pendingApprovals: 0 };
    mutate.mockImplementationOnce((_v, opts) => opts.onError({ status: 401 }));
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    await userEvent.click(screen.getByTestId(ZibbyModePanelTestId.Resume));
    expect(await screen.findByTestId(ZibbyModePanelTestId.ResumeError)).toHaveTextContent(
      "operátorský token",
    );
    await userEvent.type(screen.getByTestId(ZibbyModePanelTestId.TokenInput), "zby_op_x");
    await userEvent.click(screen.getByTestId(ZibbyModePanelTestId.TokenSave));
    expect(localStorage.getItem("zibby.operatorToken")).toBe("zby_op_x");
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(mutate.mock.calls[1]?.[0]).toEqual({ body: { paused: false } });
  });

  it("writes only the mode for the clicked step, never the table", async () => {
    mutateAsync.mockResolvedValue({});
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    expect(screen.getByTestId(StepSliderTestId.Thumb)).toHaveAttribute("aria-valuetext", "Ručně");
    await userEvent.click(screen.getByTestId(`${StepSliderTestId.Step}-auto`));
    expect(mutateAsync.mock.calls[0]?.[0]).toEqual({ body: { mode: "auto" } });
    await userEvent.click(screen.getByTestId(`${StepSliderTestId.Step}-semi`));
    expect(mutateAsync.mock.calls[1]?.[0]).toEqual({ body: { mode: "semi" } });
  });

  it("moves with the keyboard", async () => {
    mutateAsync.mockResolvedValue({});
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    fireEvent.keyDown(screen.getByTestId(StepSliderTestId.Thumb), { key: "ArrowRight" });
    expect(mutateAsync.mock.calls[0]?.[0].body.mode).toBe("semi");
  });

  it("snaps a dragged thumb to the nearest step on release", async () => {
    mutateAsync.mockResolvedValue({});
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    const track = screen.getByTestId(StepSliderTestId.Track);
    track.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect;
    // jsdom has no PointerEvent, so clientX must be set on the event by hand.
    const at = (type: "pointerDown" | "pointerUp", clientX: number) => {
      const ev = createEvent[type](track, { pointerId: 1 });
      Object.defineProperty(ev, "clientX", { value: clientX });
      fireEvent(track, ev);
    };
    at("pointerDown", 20);
    at("pointerUp", 290);
    expect(mutateAsync.mock.calls[0]?.[0].body.mode).toBe("auto");
  });

  it("asks for the operator token on 401, stores it and retries the chosen level", async () => {
    mutateAsync.mockRejectedValueOnce({ status: 401 }).mockResolvedValue({});
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    await userEvent.click(screen.getByTestId(`${StepSliderTestId.Step}-auto`));
    expect(await screen.findByTestId(ZibbyModePanelTestId.AutoError)).toHaveTextContent(
      "operátorský token",
    );
    await userEvent.type(screen.getByTestId(ZibbyModePanelTestId.TokenInput), "zby_op_x");
    await userEvent.click(screen.getByTestId(ZibbyModePanelTestId.TokenSave));
    expect(localStorage.getItem("zibby.operatorToken")).toBe("zby_op_x");
    expect(mutateAsync).toHaveBeenCalledTimes(2);
    expect(mutateAsync.mock.calls[1]?.[0].body.mode).toBe("auto");
  });

  it("turns the pill amber in full Automat and grey again when paused", () => {
    status = {
      paused: false,
      mode: "auto",
      pendingApprovals: 0,
    };
    const { unmount } = renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.Root)).toHaveAttribute("data-status", "auto");
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Automat");
    unmount();
    status = { ...status, paused: true };
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.Root)).toHaveAttribute("data-status", "paused");
  });
});

describe("ZibbyModeChange", () => {
  it("opens the same status sheet from its trigger", async () => {
    status = { paused: true, mode: "manual", pendingApprovals: 0 };
    renderAutonomy(
      <ZibbyModeChange renderTrigger={(open) => <Button onClick={open}>open</Button>} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    expect(screen.getByTestId(ZibbyModePanelTestId.Resume)).toBeInTheDocument();
  });
});
