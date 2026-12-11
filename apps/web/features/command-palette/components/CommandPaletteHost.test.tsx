import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { CommandPaletteTestId } from "@zibby/design-system";
import { renderWithProviders, screen } from "../../../test/render";

// Every domain the broadened index (ZB-12) reads is backed by its own hook —
// stub each with one fixture so the test controls exactly what comes back and
// never hits the network, mirroring `ChatSearch.test.tsx`'s pattern.
const push = vi.fn();
const openNewTask = vi.fn();
vi.mock("../../tasks", () => ({ useNewTask: () => ({ open: openNewTask }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { hooks } = vi.hoisted(() => ({
  hooks: {
    approvals: [] as Array<{ id: string; requestedAt: string; riskType?: string }>,
    approve: vi.fn(),
    theme: "light" as "light" | "dark" | "system",
    resolved: "light" as "light" | "dark",
    setTheme: vi.fn(),
    chat: { open: vi.fn(), setInitialText: vi.fn() },
  },
}));

vi.mock("../../chat", () => ({ useOptionalChat: () => hooks.chat }));

vi.mock("../../approvals", () => ({
  useApprovalsQuery: () => ({ data: hooks.approvals }),
  useApproveMutation: () => ({ mutate: hooks.approve }),
}));
vi.mock("../../../state/appearance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../state/appearance")>()),
  useAppearance: () => ({ theme: hooks.theme, setTheme: hooks.setTheme }),
}));
vi.mock("@zibby/design-system", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@zibby/design-system")>()),
  useResolvedTheme: () => hooks.resolved,
}));
vi.mock("../../departments/queries", () => ({
  useDepartmentsQuery: () => ({ data: [{ id: "dev", name: "Development" }] }),
}));
vi.mock("../../agents/queries", () => ({
  useAgentsQuery: () => ({
    data: [{ id: "alice", name: "alice", displayName: "Alice", department: "dev" }],
  }),
}));
vi.mock("../../tasks/queries", () => ({
  useTaskParentsInfiniteQuery: () => ({ data: [] }),
}));
vi.mock("../../goals/queries", () => ({ useGoalsQuery: () => ({ data: [] }) }));
vi.mock("../../companies/queries", () => ({ useCompaniesQuery: () => ({ data: [] }) }));
vi.mock("../../teams/queries", () => ({ useTeamsQuery: () => ({ data: [] }) }));
vi.mock("../../projects/queries", () => ({ useProjectsQuery: () => ({ data: [] }) }));
vi.mock("../../workflows/queries", () => ({ useWorkflowsQuery: () => ({ data: [] }) }));
vi.mock("../../skills/queries", () => ({ useSkillsQuery: () => ({ data: [] }) }));
vi.mock("../../mcp/queries", () => ({ useMcpServersQuery: () => ({ data: [] }) }));
vi.mock("../../hooks/queries", () => ({ useHooksQuery: () => ({ data: [] }) }));
vi.mock("../../commands/queries", () => ({ useCommandsQuery: () => ({ data: [] }) }));
vi.mock("../../automations/queries", () => ({ useAutomationsQuery: () => ({ data: [] }) }));
vi.mock("../../knowledge/queries", () => ({
  useMemorySearchQuery: () => ({ data: undefined, isFetching: false }),
}));

import { CommandPaletteHost } from "./CommandPaletteHost";

function Harness(props: Partial<Parameters<typeof CommandPaletteHost>[0]> = {}) {
  return (
    <CommandPaletteHost onOpenApproval={vi.fn()} onOpenChange={vi.fn()} open={false} {...props} />
  );
}

describe("CommandPaletteHost", () => {
  beforeEach(() => {
    hooks.approve.mockClear();
    hooks.setTheme.mockClear();
    push.mockClear();
  });

  it("renders nothing while closed", () => {
    renderWithProviders(<Harness open={false} />);
    expect(screen.queryByTestId(CommandPaletteTestId.Root)).not.toBeInTheDocument();
  });

  it("lists the live index once open, including a department and an agent", () => {
    renderWithProviders(<Harness open />);
    expect(screen.getByTestId(CommandPaletteTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(`${CommandPaletteTestId.Item}-dev`)).toBeInTheDocument();
    expect(screen.getByTestId(`${CommandPaletteTestId.Item}-alice`)).toBeInTheDocument();
    expect(screen.getByTestId(`${CommandPaletteTestId.Item}-new-task`)).toBeInTheDocument();
  });

  it("filters the list as the operator types", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Harness open />);

    await user.type(screen.getByTestId(CommandPaletteTestId.Input), "alice");

    expect(screen.getByTestId(`${CommandPaletteTestId.Item}-alice`)).toBeInTheDocument();
    expect(screen.queryByTestId(`${CommandPaletteTestId.Item}-dev`)).not.toBeInTheDocument();
  });

  it("picking a department navigates to its team tab and closes the palette", async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<Harness open onOpenChange={onOpenChange} />);

    await user.click(screen.getByTestId(`${CommandPaletteTestId.Item}-dev`));

    expect(push).toHaveBeenCalledWith("/workforce/departments/dev/team");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("'New task' opens the new-task sheet", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Harness open />);

    await user.click(screen.getByTestId(`${CommandPaletteTestId.Item}-new-task`));

    expect(openNewTask).toHaveBeenCalledWith();
  });

  it("'Toggle theme' flips the resolved theme (system on a light OS → dark)", async () => {
    hooks.theme = "system";
    hooks.resolved = "light";
    const user = userEvent.setup();
    renderWithProviders(<Harness open />);

    await user.click(screen.getByTestId(`${CommandPaletteTestId.Item}-toggle-theme`));

    expect(hooks.setTheme).toHaveBeenCalledWith("dark");
  });

  it("hides 'Approve next' when nothing is pending", () => {
    hooks.approvals = [];
    renderWithProviders(<Harness open />);
    expect(
      screen.queryByTestId(`${CommandPaletteTestId.Item}-approve-next`),
    ).not.toBeInTheDocument();
  });

  it("'Approve next' quick-approves the oldest non-high-risk pending approval", async () => {
    hooks.approvals = [
      { id: "newer", requestedAt: "2026-09-25T10:00:00.000Z" },
      { id: "older", requestedAt: "2026-09-25T08:00:00.000Z" },
    ];
    const user = userEvent.setup();
    renderWithProviders(<Harness open />);

    await user.click(screen.getByTestId(`${CommandPaletteTestId.Item}-approve-next`));

    expect(hooks.approve).toHaveBeenCalledWith({ params: { id: "older" }, body: {} });
  });

  it("'Approve next' opens the approval sheet instead of quick-approving a high-risk pick", async () => {
    hooks.approvals = [
      { id: "risky", requestedAt: "2026-09-25T08:00:00.000Z", riskType: "platba" },
    ];
    const onOpenApproval = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<Harness open onOpenApproval={onOpenApproval} />);

    await user.click(screen.getByTestId(`${CommandPaletteTestId.Item}-approve-next`));

    expect(onOpenApproval).toHaveBeenCalledWith("risky");
    expect(hooks.approve).not.toHaveBeenCalled();
  });

  it("'Ask Zibby' is the only row when nothing matches and only prefills the chat", async () => {
    hooks.chat.open.mockClear();
    hooks.chat.setInitialText.mockClear();
    const user = userEvent.setup();
    renderWithProviders(<Harness open />);
    expect(screen.queryByTestId(`${CommandPaletteTestId.Item}-ask-zibby`)).not.toBeInTheDocument();

    await user.type(screen.getByTestId(CommandPaletteTestId.Input), "why is ci red");
    const items = screen.getAllByTestId(new RegExp(`^${CommandPaletteTestId.Item}-`));
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent("Zeptat se Zibbyho: why is ci red");

    await user.click(items[0]!);
    expect(hooks.chat.setInitialText).toHaveBeenCalledWith("why is ci red");
    expect(hooks.chat.open).toHaveBeenCalledWith();
  });

  it("'Ask Zibby' trails the matches as the last row", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Harness open />);
    await user.type(screen.getByTestId(CommandPaletteTestId.Input), "alice");
    const items = screen.getAllByTestId(new RegExp(`^${CommandPaletteTestId.Item}-`));
    expect(items.at(-1)).toHaveAttribute("data-testid", `${CommandPaletteTestId.Item}-ask-zibby`);
  });
});
