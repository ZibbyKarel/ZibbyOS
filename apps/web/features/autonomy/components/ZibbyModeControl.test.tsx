import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AutonomyStatus } from "@zibby/contracts";
import {
  Button,
  OptionToggleTestId,
  ZibbySectionTestId,
  ZibbyStatusMenuTestId,
} from "@zibby/design-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderAutonomy } from "../test/renderAutonomy";
import { ZibbyModeChange, ZibbyModeControl, ZibbyModeControlTestId } from "./ZibbyModeControl";
import { ZibbyModePanelTestId } from "./ZibbyModePanel";

let status: AutonomyStatus = { paused: false, pendingApprovals: 3 };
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
vi.mock("../queries", () => ({ useAutonomyQuery: () => ({ data: status }) }));
vi.mock("../mutations", () => ({
  useSetAutonomyMutation: () => ({ mutate, mutateAsync, isPending: false }),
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
    pendingApprovals: 3,
    automation: {
      companies: { acme: { autoReview: "auto" } },
      teams: {},
      projects: {},
    },
  };
});

const opt = (id: "asleep" | "on") => screen.getByTestId(`${OptionToggleTestId.Option}-${id}`);
const openPanel = () => userEvent.click(screen.getByTestId(ZibbySectionTestId.StatusButton));

describe("ZibbyModeControl", () => {
  it("opens Zibby from the orb and the status popover from the status button", async () => {
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.Root)).toHaveAttribute("data-status", "auto");
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Ve službě");
    await userEvent.click(screen.getByTestId(ZibbyModeControlTestId.Root));
    expect(openChat).toHaveBeenCalled();
    expect(screen.getByTestId(ZibbySectionTestId.CompanyButton)).toHaveTextContent("Acme");
    await openPanel();
    expect(screen.getByTestId(ZibbyStatusMenuTestId.Head)).toHaveTextContent("Ve službě");
    expect(screen.queryByText(/schválení/)).toBeNull();
    expect(screen.getByTestId(ZibbyModePanelTestId.Levels)).toHaveTextContent("Povoleno pro: Acme");
  });

  it("the label stays Ve službě while an approval is pending or a chat runs", () => {
    sessions = [{ status: "running" }];
    const { unmount } = renderAutonomy(<ZibbyModeControl />);
    const button = () => screen.getByTestId(ZibbySectionTestId.StatusButton);
    expect(button()).toHaveTextContent("Ve službě");
    expect(button()).not.toHaveTextContent("Pracuje");
    unmount();
    approvals = [{ id: "a1" }];
    renderAutonomy(<ZibbyModeControl />);
    expect(button()).toHaveTextContent("Ve službě");
    expect(button()).not.toHaveTextContent("Čeká na mě");
  });

  it("on duty reads Ve službě with the amber glow", () => {
    status = { paused: false, pendingApprovals: 0 };
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Ve službě");
    expect(screen.getByTestId(ZibbySectionTestId.Root)).toHaveAttribute("data-status", "auto");
  });

  it("the duty toggle is on while active; switching it off pauses without a token", async () => {
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    expect(opt("on")).toHaveAttribute("aria-pressed", "true");
    expect(opt("on")).toHaveTextContent("Zibby ve službě");
    expect(opt("asleep")).toHaveTextContent("Zibby spí");
    await userEvent.click(opt("asleep"));
    expect(mutate.mock.calls[0]?.[0]).toEqual({ body: { paused: true } });
  });

  it("clicking the active option calls neither pause nor resume", async () => {
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    await userEvent.click(opt("on"));
    expect(mutate).not.toHaveBeenCalled();
  });

  it("off duty: clicking the asleep option does nothing", async () => {
    status = { paused: true, pendingApprovals: 0 };
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    await userEvent.click(opt("asleep"));
    expect(mutate).not.toHaveBeenCalled();
  });

  it("off duty: reads Spí, the toggle resumes (PUT paused:false), no link to the page for it", async () => {
    status = { paused: true, pendingApprovals: 0 };
    renderAutonomy(<ZibbyModeControl />);
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Spí");
    expect(screen.getByTestId(ZibbySectionTestId.Root)).toHaveAttribute("data-status", "paused");
    await openPanel();
    expect(screen.getByTestId(ZibbyModePanelTestId.Levels)).toHaveTextContent(
      "Nikde nic nepovoleno",
    );
    await userEvent.click(opt("on"));
    expect(mutate.mock.calls[0]?.[0]).toEqual({ body: { paused: false } });
    expect(push).not.toHaveBeenCalled();
  });

  it("resume without a stored token: 401 shows the token field, saving it retries the resume", async () => {
    status = { paused: true, pendingApprovals: 0 };
    mutate.mockImplementationOnce((_v, opts) => opts.onError({ status: 401 }));
    renderAutonomy(<ZibbyModeControl />);
    await openPanel();
    await userEvent.click(opt("on"));
    expect(await screen.findByTestId(ZibbyModePanelTestId.ResumeError)).toHaveTextContent(
      "operátorský token",
    );
    await userEvent.type(screen.getByTestId(ZibbyModePanelTestId.TokenInput), "zby_op_x");
    await userEvent.click(screen.getByTestId(ZibbyModePanelTestId.TokenSave));
    expect(localStorage.getItem("zibby.operatorToken")).toBe("zby_op_x");
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(mutate.mock.calls[1]?.[0]).toEqual({ body: { paused: false } });
  });
});

describe("ZibbyModeChange", () => {
  it("opens the same status sheet from its trigger", async () => {
    status = { paused: true, pendingApprovals: 0 };
    renderAutonomy(
      <ZibbyModeChange renderTrigger={(open) => <Button onClick={open}>open</Button>} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    expect(opt("on")).toBeInTheDocument();
  });
});
