import { beforeEach, describe, expect, it, vi } from "vitest";
import { ListToolbarTestId } from "@zibby/design-system";
import {
  DataTableTestId,
  EntityCardTestId,
  ListHeaderTestId,
  RegistryRowTestId,
  SkillTileTestId,
  SubNavTestId,
} from "@zibby/design-system";
import { renderWithProviders as render, screen, within } from "../../../test/render";
import { AgentsByDepartmentTestId } from "../../agents/components/AgentsByDepartment";
import userEvent from "@testing-library/user-event";
import { RegistriesScreen, RegistriesScreenTestId } from "./RegistriesScreen";
import { OperatorTokenNoticeTestId } from "../../ai-providers";

const push = vi.fn();
const replace = vi.fn();
let search = "";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
  usePathname: () => "/x",
  useSearchParams: () => new URLSearchParams(search),
}));
beforeEach(() => {
  search = "";
});

vi.mock("../queries", () => ({
  useRegistryBindingsQuery: () => ({
    data: {
      skills: { "code-review": ["dev", "qa"] },
      mcp: {},
      hooks: {},
      commands: {},
    },
  }),
}));

vi.mock("../../marketplaces/queries", () => ({
  useMarketplaceSkillsQuery: () => ({
    data: [
      {
        id: "zibby:todo",
        name: "zibby:todo",
        desc: "Manage TODO",
        marketplace: "zibby",
        plugin: "zibby",
      },
    ],
  }),
  useMarketplacesQuery: () => ({ data: [{ id: "zibby-skills" }, { id: "other" }] }),
}));

vi.mock("../../skills/queries", () => ({
  useSkillsQuery: () => ({
    data: [
      { id: "code-review", name: "Code review", desc: "Reviews PRs", category: "quality" },
      {
        id: "security-audit",
        name: "security-audit",
        desc: "Audits code",
        source: {
          owner: "cloudflare",
          repo: "skills",
          url: "https://github.com/cloudflare/skills",
          path: "security-audit",
          sha: "aaa",
          treeSha: "t",
          installedAt: "2026-10-01T00:00:00Z",
          updatedAt: "2026-10-01T00:00:00Z",
          checkedAt: "2026-10-01T00:00:00Z",
        },
      },
    ],
    isPending: false,
    isError: false,
  }),
  useSkillCategoriesQuery: () => ({ data: [{ name: "quality" }] }),
}));

const { syncAll, toast, updateMarketplace, createHook } = vi.hoisted(() => ({
  createHook: { error: null as unknown },
  syncAll: vi.fn(),
  toast: vi.fn(),
  updateMarketplace: vi.fn(),
}));
vi.mock("../../skills/mutations", () => ({
  useCreateSkillMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useSyncAllExternalSkillsMutation: () => ({ mutate: syncAll, isPending: false }),
  useScanExternalSkillsMutation: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useInstallExternalSkillsMutation: () => ({
    mutate: vi.fn(),
    reset: vi.fn(),
    isPending: false,
    isError: false,
  }),
}));
vi.mock("../../marketplaces/mutations", () => ({
  useUpdateMarketplaceMutation: () => ({ mutateAsync: updateMarketplace }),
}));
vi.mock("../../../components/Toaster/toastBus", () => ({ toastBus: { emit: toast } }));

vi.mock("../../mcp/queries", () => ({
  useMcpServersQuery: () => ({ data: [], isPending: false, isError: false }),
}));
vi.mock("../../mcp/mutations", () => ({
  useCreateMcpServerMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useSetMcpCredentialsMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateMcpServerMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { registryRows } = vi.hoisted(() => ({
  registryRows: { hooks: [] as unknown[], commands: [] as unknown[] },
}));

vi.mock("../../hooks/queries", () => ({
  useHooksQuery: () => ({ data: registryRows.hooks, isPending: false, isError: false }),
}));
vi.mock("../../hooks/mutations", () => ({
  useCreateHookMutation: () => ({ mutate: vi.fn(), isPending: false, error: createHook.error }),
}));

vi.mock("../../commands/queries", () => ({
  useCommandsQuery: () => ({ data: registryRows.commands, isPending: false, isError: false }),
}));
vi.mock("../../commands/mutations", () => ({
  useCreateCommandMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("../../agents/queries", () => ({
  useAgentsQuery: () => ({
    data: [
      { id: "koder", name: "koder", displayName: "Kevin", category: "dev", departments: ["dev"] },
    ],
    isPending: false,
    isError: false,
  }),
  useCategoriesQuery: () => ({ data: [{ name: "dev" }] }),
}));
beforeEach(() => {
  push.mockReset();
  replace.mockReset();
  registryRows.hooks = [];
  registryRows.commands = [];
});

describe("RegistriesScreen — /system/registries/[kind]", () => {
  it("renders skills as cards with a derived Bound in footer, not a table", () => {
    render(<RegistriesScreen kind="skills" />);
    expect(screen.queryByTestId(DataTableTestId.Root)).toBeNull();
    // Order: External, From marketplaces, Local.
    const sections = ["external", "marketplaces", "local"].map((k) =>
      screen.getByTestId(`${RegistriesScreenTestId.SkillSection}-${k}`),
    );
    expect(within(sections[1]!).getByText("zibby:todo")).toBeInTheDocument();
    expect(within(sections[0]!).getByText("security-audit")).toBeInTheDocument();
    const cards = within(sections[2]!).getAllByTestId(SkillTileTestId.Root);
    expect(cards).toHaveLength(1);
    expect(within(cards[0]!).getByTestId(SkillTileTestId.Name)).toHaveTextContent("code-review");
    // Derived from the mocked bindings — department codes render as Tags in the footer.
    const boundIn = within(cards[0]!).getByTestId(RegistriesScreenTestId.BoundIn);
    expect(within(boundIn).getByText("DEV")).toBeInTheDocument();
    expect(within(boundIn).getByText("QA")).toBeInTheDocument();
    // An unbound skill draws no footer.
    expect(within(sections[0]!).queryByTestId(RegistriesScreenTestId.BoundIn)).toBeNull();
  });

  it("a card click opens the skill's detail page", async () => {
    render(<RegistriesScreen kind="skills" />);
    const local = screen.getByTestId(`${RegistriesScreenTestId.SkillSection}-local`);
    const open = within(local).getByTestId(SkillTileTestId.Open);
    expect(open).toHaveAccessibleName("Otevřít Code review");
    await userEvent.click(open);
    expect(push).toHaveBeenCalledWith("/system/registries/skills/code-review");
  });

  it("renders agents as department sections of cards, not a table", () => {
    render(<RegistriesScreen kind="agents" />);
    expect(screen.queryByTestId(DataTableTestId.Root)).toBeNull();
    const section = screen.getByTestId(`${AgentsByDepartmentTestId.Section}-dev`);
    expect(within(section).getByTestId(EntityCardTestId.Root)).toBeInTheDocument();
    expect(within(section).getByText(/DEV · 1/)).toBeInTheDocument();
  });

  it("the agents add button opens the new-agent page instead of a dialog", async () => {
    render(<RegistriesScreen kind="agents" />);
    await userEvent.click(screen.getByRole("button", { name: /agent/i }));
    expect(push).toHaveBeenCalledWith("/workforce/agents/new");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["skills", "Skilly", "Hledat skilly"],
    ["commands", "Příkazy", "Hledat příkazy"],
    ["hooks", "Hooky", "Hledat hooky"],
    ["mcp", "MCP servery", "Hledat MCP servery"],
  ] as const)("%s has its own header and no in-page kind tabs", (kind, title, placeholder) => {
    render(<RegistriesScreen kind={kind} />);
    expect(screen.queryByTestId(SubNavTestId.Root)).toBeNull();
    expect(screen.getByTestId(ListHeaderTestId.Title)).toHaveTextContent(title);
    expect(
      within(screen.getByTestId(ListToolbarTestId.Search)).getByRole("textbox"),
    ).toHaveAttribute("placeholder", placeholder);
  });

  it("the add button opens the create dialog", async () => {
    render(<RegistriesScreen kind="skills" />);
    await userEvent.click(screen.getByTestId(RegistriesScreenTestId.Add));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it.each(["mcp", "hooks", "commands"] as const)(
    "renders an empty %s list as an empty state",
    (kind) => {
      render(<RegistriesScreen kind={kind} />);
      expect(screen.getByTestId(RegistriesScreenTestId.Empty)).toBeInTheDocument();
      expect(screen.queryByTestId(DataTableTestId.Root)).toBeNull();
    },
  );

  it("a hook create refused for a missing operator token shows the notice in the dialog", async () => {
    createHook.error = {
      status: 401,
      body: { message: "This operator action requires the operator token." },
    };
    try {
      render(<RegistriesScreen kind="hooks" />);
      // The empty list offers a second add button next to the header's.
      await userEvent.click(screen.getAllByTestId(RegistriesScreenTestId.Add)[0]!);
      expect(screen.getByRole("dialog")).toContainElement(
        screen.getByTestId(OperatorTokenNoticeTestId.Root),
      );
    } finally {
      createHook.error = null;
    }
  });

  it("sync all names a marketplace update refused for a missing operator token", async () => {
    syncAll.mockImplementation((_args, opts?: { onSuccess?: (res: unknown) => void }) =>
      opts?.onSuccess?.({ status: 200, body: { checked: 0, updated: [], failed: [] } }),
    );
    updateMarketplace.mockRejectedValue({
      status: 401,
      body: { message: "This operator action requires the operator token." },
    });
    render(<RegistriesScreen kind="skills" />);
    await userEvent.click(screen.getByTestId(RegistriesScreenTestId.SyncAllSkills));
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        severity: "error",
        message: "Tahle změna vyžaduje operátorský token.",
      }),
    );
    updateMarketplace.mockReset();
  });

  it("an external skill card shows its owner", () => {
    render(<RegistriesScreen kind="skills" />);
    expect(screen.getByText("security-audit")).toBeInTheDocument();
    expect(screen.getByText("cloudflare")).toBeInTheDocument();
  });

  it("the skills header installs from a repo and syncs all with a counting toast", async () => {
    syncAll.mockImplementation((_args, opts?: { onSuccess?: (res: unknown) => void }) =>
      opts?.onSuccess?.({ status: 200, body: { checked: 3, updated: ["a"], failed: ["b", "c"] } }),
    );
    updateMarketplace.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("git"));
    render(<RegistriesScreen kind="skills" />);
    const syncButton = screen.getByTestId(RegistriesScreenTestId.SyncAllSkills);
    expect(syncButton).toHaveAccessibleName("Synchronizovat vše");
    await userEvent.click(syncButton);
    expect(syncAll).toHaveBeenCalledWith({ body: {} }, expect.anything());
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ message: "Zkontrolováno 5 · aktualizováno 1 · selhalo 3" }),
      ),
    );
    expect(updateMarketplace).toHaveBeenCalledWith({ params: { id: "zibby-skills" } });
    expect(updateMarketplace).toHaveBeenCalledWith({ params: { id: "other" } });

    const installButton = screen.getByTestId(RegistriesScreenTestId.InstallSkills);
    expect(installButton).toHaveAccessibleName("Přidat z repozitáře");
    await userEvent.click(installButton);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("URL-persisted filters (todo-20)", () => {
  it("pre-fills the search box from ?q=", () => {
    search = "q=zzz";
    render(<RegistriesScreen kind="skills" />);
    expect(within(screen.getByTestId(ListToolbarTestId.Search)).getByRole("textbox")).toHaveValue(
      "zzz",
    );
  });

  it("hook and command rows carry a mono N× usage column in the phone-hidden aside (B11)", () => {
    const usage = {
      count: 3,
      lastUsedAt: "2026-12-10T10:00:00.000Z",
      since: "2026-12-01T00:00:00.000Z",
    };
    registryRows.hooks = [
      { id: "notify", event: "Stop", command: "echo hi", enabled: true, usage },
    ];
    registryRows.commands = [
      { id: "triage", instructions: "x", enabled: true, usage: { ...usage, count: 0 } },
    ];

    const { unmount } = render(<RegistriesScreen kind="hooks" />);
    const hookAside = screen.getByTestId(RegistryRowTestId.Aside);
    expect(hookAside).toHaveTextContent("3×");
    expect(within(hookAside).getByText("3×")).toHaveAttribute("title", "Běhy s tímto hookem: 3");
    unmount();

    render(<RegistriesScreen kind="commands" />);
    // Unused: a dash titled with the since date, never a bare 0.
    const commandAside = screen.getByTestId(RegistryRowTestId.Aside);
    expect(commandAside).not.toHaveTextContent("0×");
    expect(within(commandAside).getByText("–").getAttribute("title")).toMatch(
      /^Nepoužito od .*2026$/,
    );
  });
});
