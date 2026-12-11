import { renderWithProviders as render, screen } from "../../test/render";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServer } from "@zibby/contracts";
import { DetailScreen, McpDetailScreenTestId } from "./DetailScreen";
import { McpServerFormTestId } from "./components/McpServerFormFields";
import { holdToConfirm } from "../../test/holdToConfirm";
import { DetailLayoutTestId } from "../../components/DetailLayout/DetailLayout";
import { OperatorTokenNoticeTestId } from "../ai-providers";
import { McpHealthTestId } from "./components/McpHealthPanels";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const SERVER: McpServer = {
  id: "github",
  type: "stdio",
  name: "GitHub",
  command: "npx",
  args: ["-y", "server-github"],
  enabled: true,
  hasCredentials: true,
};

const { hooks } = vi.hoisted(() => ({
  hooks: {
    server: { data: undefined as unknown, isPending: false, isError: false, refetch: vi.fn() },
    update: vi.fn(),
    del: vi.fn(),
    setCredentials: vi.fn(),
    probe: vi.fn(),
    probeError: null as unknown,
    deleteError: null as unknown,
  },
}));

vi.mock("./queries", () => ({
  useMcpServerQuery: () => hooks.server,
}));
vi.mock("./mutations", () => ({
  useUpdateMcpServerMutation: () => ({ mutate: hooks.update, isPending: false }),
  useDeleteMcpServerMutation: () => ({
    mutate: hooks.del,
    isPending: false,
    error: hooks.deleteError,
  }),
  useSetMcpCredentialsMutation: () => ({ mutate: hooks.setCredentials, isPending: false }),
  useProbeMcpServerMutation: () => ({
    mutate: hooks.probe,
    isPending: false,
    error: hooks.probeError,
  }),
}));

describe("mcp DetailScreen (N4e grammar)", () => {
  beforeEach(() => {
    push.mockClear();
    hooks.update.mockClear();
    hooks.del.mockClear();
    hooks.setCredentials.mockClear();
    hooks.probe.mockClear();
    hooks.probeError = null;
    hooks.deleteError = null;
    hooks.server = { data: SERVER, isPending: false, isError: false, refetch: vi.fn() };
  });

  it("a delete refused for a missing operator token shows the operator-token notice", () => {
    hooks.deleteError = {
      status: 401,
      body: { message: "This operator action requires the operator token." },
    };
    render(<DetailScreen serverId="context7" />);
    expect(screen.getByTestId(OperatorTokenNoticeTestId.Root)).toBeInTheDocument();
  });

  it("shows no save indicator for the pristine loaded server", () => {
    render(<DetailScreen serverId="github" />);
    expect(screen.queryByTestId(DetailLayoutTestId.SaveState)).not.toBeInTheDocument();
  });

  it("locks the transport and shows top-right actions by accessible name", () => {
    render(<DetailScreen serverId="github" />);
    expect(screen.getByRole("button", { name: "Uložit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Smazat" })).toBeInTheDocument();
    expect(screen.getByTestId(McpServerFormTestId.Type).tagName).not.toBe("INPUT");
    expect(screen.getByTestId(McpServerFormTestId.Type)).toHaveTextContent("stdio");
  });

  it("Save patches the config; a fresh token rides the SEPARATE credentials mutation", async () => {
    hooks.update.mockImplementation((_vars, opts?: { onSuccess?: () => void }) =>
      opts?.onSuccess?.(),
    );
    render(<DetailScreen serverId="github" />);
    await userEvent.type(screen.getByTestId(McpServerFormTestId.AuthToken), "gh-secret");
    await userEvent.click(screen.getByTestId(McpDetailScreenTestId.Save));

    expect(hooks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        params: { id: "github" },
        body: expect.objectContaining({ command: "npx" }),
      }),
      expect.anything(),
    );
    // Never folded into the patch — persisted out-of-band.
    expect(JSON.stringify(hooks.update.mock.calls[0]![0])).not.toContain("gh-secret");
    expect(hooks.setCredentials).toHaveBeenCalledWith({
      params: { id: "github" },
      body: { authToken: "gh-secret" },
    });
  });

  it("Delete asks in a CONFIRM dialog, then deletes and navigates back to /mcp", async () => {
    hooks.del.mockImplementation((_args, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
    render(<DetailScreen serverId="github" />);
    await userEvent.click(screen.getByTestId(McpDetailScreenTestId.Delete));
    expect(screen.getByText("Smazat MCP server?")).toBeInTheDocument();
    const confirm = screen
      .getAllByRole("button", { name: "Smazat" })
      .find((b) => b !== screen.getByTestId(McpDetailScreenTestId.Delete));
    holdToConfirm(confirm!);
    expect(hooks.del).toHaveBeenCalledWith(
      { params: { id: "github" } },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    expect(push).toHaveBeenCalledWith("/system/registries/mcp");
  });

  describe("Health + Tools (last probe)", () => {
    const withProbe = (lastProbe: unknown) => {
      hooks.server = {
        data: { ...SERVER, lastProbe },
        isPending: false,
        isError: false,
        refetch: vi.fn(),
      };
    };

    it("never checked: neutral state, no time/latency, tools empty state; nothing probes on load", () => {
      render(<DetailScreen serverId="github" />);
      expect(screen.getByTestId(McpHealthTestId.State)).toHaveTextContent("Neověřeno");
      expect(screen.queryByTestId(McpHealthTestId.Checked)).not.toBeInTheDocument();
      expect(screen.queryByTestId(McpHealthTestId.Latency)).not.toBeInTheDocument();
      expect(screen.getByTestId(McpHealthTestId.ToolsEmpty)).toHaveTextContent(
        "Spusť kontrolu, ať se nástroje vypíšou.",
      );
      expect(hooks.probe).not.toHaveBeenCalled();
    });

    it("ok: state, relative time, mono latency and the tools table", () => {
      withProbe({
        ok: true,
        checkedAt: new Date().toISOString(),
        latencyMs: 42,
        tools: [{ name: "create_issue", description: "Open a GitHub issue" }],
      });
      render(<DetailScreen serverId="github" />);
      expect(screen.getByTestId(McpHealthTestId.State)).toHaveTextContent("V pořádku");
      expect(screen.getByTestId(McpHealthTestId.Checked)).toHaveTextContent("ověřeno");
      expect(screen.getByTestId(McpHealthTestId.Latency)).toHaveTextContent("42 ms");
      expect(screen.getByText("create_issue")).toBeInTheDocument();
      expect(screen.getByText("Open a GitHub issue")).toBeInTheDocument();
      expect(screen.queryByTestId(McpHealthTestId.Error)).not.toBeInTheDocument();
    });

    it("failed: state word and the error sentence", () => {
      withProbe({
        ok: false,
        checkedAt: new Date().toISOString(),
        error: "No answer within 10 s.",
      });
      render(<DetailScreen serverId="github" />);
      expect(screen.getByTestId(McpHealthTestId.State)).toHaveTextContent("Selhalo");
      expect(screen.getByTestId(McpHealthTestId.Error)).toHaveTextContent("No answer within 10 s.");
    });

    it("Check now runs the probe mutation for this server", async () => {
      render(<DetailScreen serverId="github" />);
      await userEvent.click(screen.getByTestId(McpHealthTestId.CheckNow));
      expect(hooks.probe).toHaveBeenCalledWith({ params: { id: "github" } });
    });

    it("a probe refused for a missing operator token shows the operator-token notice", () => {
      hooks.probeError = {
        status: 401,
        body: { message: "This operator action requires the operator token." },
      };
      render(<DetailScreen serverId="github" />);
      expect(screen.getByTestId(OperatorTokenNoticeTestId.Root)).toBeInTheDocument();
    });
  });
});
