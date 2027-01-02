import { renderWithProviders as render, screen } from "../../../test/render";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketplaceDetail } from "@zibby/contracts";
import { MarketplacePluginTableTestId } from "../components/MarketplacePluginTable";
import {
  MarketplaceDetailScreen,
  MarketplaceDetailScreenTestId,
  sourceHref,
} from "./MarketplaceDetailScreen";
import { holdToConfirm } from "../../../test/holdToConfirm";
import { OperatorTokenNoticeTestId } from "../../ai-providers";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const DETAIL: MarketplaceDetail = {
  id: "zibby-skills",
  source: "/repo/skills",
  devMode: true,
  localPath: "/repo/skills",
  managedClone: false,
  addedAt: "2026-10-26T10:00:00.000Z",
  plugins: [
    {
      name: "zibby",
      version: "1.2.0",
      installed: true,
      linked: true,
      skills: [{ name: "standup-post", description: "Post the standup" }],
      agents: [],
      commands: [],
      hooks: true,
      mcpServers: ["jira"],
    },
    {
      name: "extras",
      installed: false,
      linked: false,
      skills: [],
      agents: [],
      commands: [],
      hooks: false,
      mcpServers: [],
    },
  ],
};

const { hooks } = vi.hoisted(() => ({
  hooks: {
    query: { data: undefined as unknown, isPending: false, isError: false, refetch: vi.fn() },
    update: vi.fn(),
    installAll: vi.fn(),
    install: vi.fn(),
    uninstall: vi.fn(),
    remove: vi.fn(),
    failing: false,
    failError: null as unknown,
  },
}));

const idle = (mutate: ReturnType<typeof vi.fn>) => ({
  mutate,
  isPending: false,
  isError: false,
  error: null,
});

vi.mock("../queries", () => ({ useMarketplaceQuery: () => hooks.query }));
vi.mock("../mutations", () => ({
  useUpdateMarketplaceMutation: () => idle(hooks.update),
  useInstallAllPluginsMutation: () => idle(hooks.installAll),
  useInstallPluginMutation: () => idle(hooks.install),
  useUninstallPluginMutation: () =>
    hooks.failing
      ? {
          mutate: hooks.uninstall,
          isPending: false,
          isError: true,
          error: hooks.failError,
        }
      : idle(hooks.uninstall),
  useRemoveMarketplaceMutation: () => idle(hooks.remove),
}));

describe("MarketplaceDetailScreen", () => {
  beforeEach(() => {
    push.mockClear();
    for (const m of [hooks.update, hooks.installAll, hooks.install, hooks.uninstall, hooks.remove])
      m.mockReset();
    hooks.failing = false;
    hooks.failError = { status: 502, body: { message: "claude: uninstall failed" } };
    hooks.query = { data: DETAIL, isPending: false, isError: false, refetch: vi.fn() };
  });

  it("shows header, mode and one table row per plugin with its component counts", () => {
    render(<MarketplaceDetailScreen marketplaceId="zibby-skills" />);
    expect(screen.getByTestId(MarketplaceDetailScreenTestId.Mode)).toHaveTextContent(
      "Vývojářský režim",
    );
    expect(screen.getByTestId(MarketplaceDetailScreenTestId.Source)).toHaveTextContent(
      "/repo/skills",
    );
    expect(screen.getByText("zibby")).toBeInTheDocument();
    expect(screen.getByText("extras")).toBeInTheDocument();
    expect(screen.getByText("Nainstalováno 1 z 2 pluginů")).toBeInTheDocument();
    expect(screen.getAllByTestId(MarketplacePluginTableTestId.Installed)).toHaveLength(2);
    expect(screen.getByTestId(MarketplacePluginTableTestId.Linked)).toBeInTheDocument();
  });

  it("Install and Uninstall target the right plugin", async () => {
    render(<MarketplaceDetailScreen marketplaceId="zibby-skills" />);
    await userEvent.click(screen.getByTestId(MarketplacePluginTableTestId.Install));
    expect(hooks.install).toHaveBeenCalledWith({
      params: { id: "zibby-skills", plugin: "extras" },
    });
    await userEvent.click(screen.getByTestId(MarketplacePluginTableTestId.Uninstall));
    expect(hooks.uninstall).toHaveBeenCalledWith({
      params: { id: "zibby-skills", plugin: "zibby" },
    });
  });

  it("Update and Install all fire their mutations", async () => {
    render(<MarketplaceDetailScreen marketplaceId="zibby-skills" />);
    await userEvent.click(screen.getByTestId(MarketplaceDetailScreenTestId.Update));
    await userEvent.click(screen.getByTestId(MarketplaceDetailScreenTestId.InstallAll));
    expect(hooks.update).toHaveBeenCalledWith({ params: { id: "zibby-skills" } });
    expect(hooks.installAll).toHaveBeenCalledWith({ params: { id: "zibby-skills" } });
  });

  it("Remove asks in a confirm dialog, then removes and navigates to the list", async () => {
    hooks.remove.mockImplementation((_v, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.());
    render(<MarketplaceDetailScreen marketplaceId="zibby-skills" />);
    await userEvent.click(screen.getByTestId(MarketplaceDetailScreenTestId.Remove));
    expect(screen.getByText("Odebrat marketplace?")).toBeInTheDocument();
    expect(hooks.remove).not.toHaveBeenCalled();
    const confirm = screen
      .getAllByRole("button", { name: "Odebrat" })
      .find((b) => b !== screen.getByTestId(MarketplaceDetailScreenTestId.Remove));
    holdToConfirm(confirm!);
    expect(hooks.remove).toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/workforce/marketplaces");
  });

  it("surfaces the failure of the most recent action only", async () => {
    hooks.failing = true;
    render(<MarketplaceDetailScreen marketplaceId="zibby-skills" />);
    await userEvent.click(screen.getByTestId(MarketplacePluginTableTestId.Uninstall));
    expect(screen.getByTestId(MarketplaceDetailScreenTestId.Error)).toHaveTextContent(
      "claude: uninstall failed",
    );
    // A newer action starts — the stale uninstall failure no longer shows.
    await userEvent.click(screen.getByTestId(MarketplaceDetailScreenTestId.Update));
    expect(screen.queryByTestId(MarketplaceDetailScreenTestId.Error)).toBeNull();
  });

  it("a refused action (no operator token) shows the operator-token notice", async () => {
    hooks.failing = true;
    hooks.failError = {
      status: 401,
      body: { message: "This operator action requires the operator token." },
    };
    render(<MarketplaceDetailScreen marketplaceId="zibby-skills" />);
    await userEvent.click(screen.getByTestId(MarketplacePluginTableTestId.Uninstall));
    expect(screen.getByTestId(OperatorTokenNoticeTestId.Root)).toBeInTheDocument();
    expect(screen.queryByTestId(MarketplaceDetailScreenTestId.Error)).toBeNull();
  });
});

describe("sourceHref", () => {
  it("links http(s) URLs and GitHub shorthands, not local paths", () => {
    expect(sourceHref("https://github.com/ZibbyKarel/skills")).toBe(
      "https://github.com/ZibbyKarel/skills",
    );
    expect(sourceHref("ZibbyKarel/skills")).toBe("https://github.com/ZibbyKarel/skills");
    expect(sourceHref("/repo/skills")).toBeUndefined();
  });

  it("locks the system marketplace: no remove, no uninstall, link to settings", () => {
    hooks.query.data = { ...DETAIL, system: { kind: "recipes", error: "no claude binary" } };
    render(<MarketplaceDetailScreen marketplaceId="zibby-skills" />);
    expect(screen.queryByTestId(MarketplaceDetailScreenTestId.Remove)).not.toBeInTheDocument();
    expect(screen.queryByTestId(MarketplacePluginTableTestId.Uninstall)).not.toBeInTheDocument();
    expect(screen.getByTestId(MarketplaceDetailScreenTestId.SystemLink)).toHaveAttribute(
      "href",
      "/system/settings/runtime#recipes",
    );
    expect(screen.getByTestId(MarketplaceDetailScreenTestId.SystemError)).toHaveTextContent(
      "no claude binary",
    );
  });
});
