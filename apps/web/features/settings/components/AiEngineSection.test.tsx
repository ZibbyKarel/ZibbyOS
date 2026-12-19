import userEvent from "@testing-library/user-event";
import { type AiEngineStatus, type SystemConfig, SystemConfigSchema } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderSettings as render, screen, within } from "../testing/renderSettings";
import { OperatorTokenNoticeTestId } from "../../ai-providers/components/OperatorTokenNotice";
import { AiEngineSection, AiEngineSectionTestId } from "./AiEngineSection";

let config: SystemConfig;
let engines: AiEngineStatus[];
let setError: unknown = null;
let switchStatus: {
  engine: "claude" | "opencode";
  pending: "claude" | "opencode" | null;
  activeRuns: number;
};
const setConfig = vi.fn();
const switchEngine = vi.fn();

vi.mock("../../system/queries", () => ({
  useSystemConfigQuery: () => ({ data: config }),
  useAiEngineSwitchQuery: () => ({ data: switchStatus }),
}));
vi.mock("../../system/mutations", () => ({
  useSwitchAiEngineMutation: () => ({
    mutate: switchEngine,
    isPending: false,
    isError: setError !== null,
    error: setError,
  }),
  useSetSystemConfigMutation: () => ({
    mutate: setConfig,
    isPending: false,
    isError: setError !== null,
    error: setError,
  }),
}));
vi.mock("../../ai-providers/queries", () => ({
  useAiEnginesQuery: () => ({ data: { engines } }),
}));

const opencode = (over: Partial<AiEngineStatus> = {}): AiEngineStatus => ({
  id: "opencode",
  available: true,
  version: "1.2.3",
  providers: [],
  models: [
    { id: "anthropic/claude-x", free: false, subscription: false, variants: [] },
    { id: "opencode/big-pickle", free: true, subscription: false, variants: [] },
  ],
  ...over,
});

beforeEach(() => {
  setConfig.mockReset();
  switchEngine.mockReset();
  switchStatus = { engine: "opencode", pending: null, activeRuns: 0 };
  setError = null;
  config = SystemConfigSchema.parse({});
  engines = [{ id: "claude", available: true, version: "2.0.0" }, opencode()];
});

const family = (name: RegExp) =>
  within(screen.getByTestId(AiEngineSectionTestId.Family)).getByRole("radio", { name });

const ids = (...models: string[]) =>
  models.map((id) => ({ id, free: false, subscription: false, variants: [] }));

describe("AiEngineSection", () => {
  const engineCard = (name: RegExp) =>
    within(screen.getByRole("radiogroup", { name: "Aktivní engine" })).getByRole("radio", { name });

  it("shows the opencode version under its card", () => {
    render(<AiEngineSection />);
    expect(screen.getByTestId(AiEngineSectionTestId.OpencodeStatus)).toHaveTextContent("1.2.3");
  });

  it("engine cards are selectable and checked follows aiEngine", () => {
    config = { ...config, aiEngine: "claude" };
    render(<AiEngineSection />);
    expect(engineCard(/^Claude/)).toHaveAttribute("aria-checked", "true");
    expect(engineCard(/^opencode/i)).toHaveAttribute("aria-checked", "false");
    expect(engineCard(/^opencode/i)).not.toHaveAttribute("aria-disabled");
  });

  it("clicking the other engine requests the switch", async () => {
    config = { ...config, aiEngine: "claude" };
    render(<AiEngineSection />);
    await userEvent.click(engineCard(/^opencode/i));
    expect(switchEngine).toHaveBeenCalledWith({ body: { engine: "opencode" } });
  });

  it("clicking the current engine does nothing unless a switch is pending", async () => {
    config = { ...config, aiEngine: "claude" };
    render(<AiEngineSection />);
    await userEvent.click(engineCard(/^Claude/));
    expect(switchEngine).not.toHaveBeenCalled();
  });

  it("a pending switch shows the note with the run count; clicking the current engine cancels it", async () => {
    config = { ...config, aiEngine: "claude" };
    switchStatus = { engine: "claude", pending: "opencode", activeRuns: 2 };
    render(<AiEngineSection />);
    const note = screen.getByTestId(AiEngineSectionTestId.PendingSwitch);
    expect(note).toHaveTextContent("2");
    expect(note).toHaveTextContent("opencode");
    await userEvent.click(engineCard(/^Claude/));
    expect(switchEngine).toHaveBeenCalledWith({ body: { engine: "claude" } });
  });

  it("an engine that is not installed is disabled", () => {
    engines = [{ id: "claude", available: false }, opencode()];
    render(<AiEngineSection />);
    expect(engineCard(/^Claude/)).toHaveAttribute("aria-disabled", "true");
  });

  it("picking a family writes tiers and default filtered by the catalog and switches to opencode", async () => {
    engines = [
      opencode({
        providers: ["opencode"],
        models: ids("claude-agent/haiku", "claude-agent/sonnet", "opencode/glm-5.3-flash-free"),
      }),
    ];
    config = { ...config, aiEngine: "claude", modelFamily: "opencode" };
    render(<AiEngineSection />);
    await userEvent.click(family(/^Claude/));
    expect(setConfig).toHaveBeenCalledWith({
      body: {
        ...config,
        modelFamily: "claude",
        opencodeModel: "claude-agent/sonnet",
        // opus / fable are not in the catalog: left unset
        opencodeTierModels: { haiku: "claude-agent/haiku", sonnet: "claude-agent/sonnet" },
      },
    });
    expect(switchEngine).toHaveBeenCalledWith({ body: { engine: "opencode" } });
  });

  it("picking a family does not request a switch when already on opencode", async () => {
    config = { ...config, aiEngine: "opencode", modelFamily: "opencode" };
    engines = [opencode({ models: ids("claude-agent/sonnet") })];
    render(<AiEngineSection />);
    await userEvent.click(family(/^Claude/));
    expect(setConfig).toHaveBeenCalled();
    expect(switchEngine).not.toHaveBeenCalled();
  });

  it("picking a family cancels a pending claude switch while on opencode", async () => {
    config = {
      ...config,
      aiEngine: "opencode",
      pendingAiEngine: "claude",
      modelFamily: "opencode",
    };
    engines = [opencode({ models: ids("claude-agent/sonnet") })];
    render(<AiEngineSection />);
    await userEvent.click(family(/^Claude/));
    expect(switchEngine).toHaveBeenCalledWith({ body: { engine: "opencode" } });
  });

  it("a family whose provider is not connected is not applied and shows the login command", async () => {
    render(<AiEngineSection />); // catalog has no openai/* model
    expect(screen.getByTestId(`${AiEngineSectionTestId.FamilyHint}-openai`)).toHaveTextContent(
      "opencode auth login openai",
    );
    await userEvent.click(family(/^OpenAI/));
    expect(setConfig).not.toHaveBeenCalled();
  });

  it("points an unconnected BlueCode family to the BlueCode card, not a terminal command", () => {
    render(<AiEngineSection />);
    const hint = screen.getByTestId(`${AiEngineSectionTestId.FamilyHint}-bluecode`);
    expect(hint).toHaveTextContent("kartě BlueCode");
    expect(hint).not.toHaveTextContent("opencode auth login");
  });

  it("writes the unfiltered preset and says so when the catalog is unreadable", async () => {
    engines = [opencode({ models: [] })];
    render(<AiEngineSection />);
    expect(screen.getByTestId(AiEngineSectionTestId.Unchecked)).toBeInTheDocument();
    await userEvent.click(family(/^OpenAI/));
    expect(setConfig).toHaveBeenCalledWith({
      body: expect.objectContaining({
        modelFamily: "openai",
        aiEngine: "opencode",
        opencodeModel: "openai/gpt-6.1-terra",
      }),
    });
  });

  it("says when the opencode binary is missing", () => {
    engines = [opencode({ available: false, version: undefined })];
    render(<AiEngineSection />);
    expect(screen.getByTestId(AiEngineSectionTestId.Blocked)).toBeInTheDocument();
  });

  it("choosing a model spread-PUTs opencodeModel", async () => {
    render(<AiEngineSection />);
    // the first picker is the default model
    await userEvent.click(screen.getAllByTestId("dropdown-trigger")[0] as HTMLElement);
    await userEvent.click(await screen.findByRole("option", { name: /big-pickle/ }));
    expect(setConfig).toHaveBeenCalledWith({
      body: { ...config, opencodeModel: "opencode/big-pickle" },
    });
  });

  it("a level whose model the catalog lacks shows where it falls back", () => {
    config = {
      ...config,
      opencodeTierModels: { opus: "claude-agent/opus", fable: "claude-agent/fable" },
    };
    engines = [opencode({ models: ids("claude-agent/opus") })];
    render(<AiEngineSection />);
    expect(screen.getByTestId(`${AiEngineSectionTestId.LevelFallback}-fable`)).toHaveTextContent(
      "→ claude-agent/opus",
    );
    expect(
      screen.queryByTestId(`${AiEngineSectionTestId.LevelFallback}-opus`),
    ).not.toBeInTheDocument();
  });

  it("maps a level to an opencode model, and clearing it drops the key", async () => {
    config = { ...config, opencodeTierModels: { opus: "anthropic/claude-x" } };
    render(<AiEngineSection />);
    const level = (tier: string) => screen.getByTestId(`${AiEngineSectionTestId.Level}-${tier}`);
    expect(screen.getByTestId(AiEngineSectionTestId.Levels)).toBeInTheDocument();
    await userEvent.click(within(level("haiku")).getByTestId("dropdown-trigger"));
    await userEvent.click(await screen.findByRole("option", { name: /big-pickle/ }));
    expect(setConfig).toHaveBeenLastCalledWith({
      body: {
        ...config,
        opencodeTierModels: { opus: "anthropic/claude-x", haiku: "opencode/big-pickle" },
      },
    });
    await userEvent.click(within(level("opus")).getByTestId("dropdown-trigger"));
    await userEvent.click(await screen.findByRole("option", { name: "— žádný —" }));
    expect(setConfig).toHaveBeenLastCalledWith({ body: { ...config, opencodeTierModels: {} } });
  });

  it("with no connected provider hints at opencode auth login; with some lists them", () => {
    const { unmount } = render(<AiEngineSection />);
    expect(screen.getByTestId(AiEngineSectionTestId.NoProviders)).toHaveTextContent(
      "opencode auth login",
    );
    unmount();
    engines = [opencode({ providers: ["openai"] })];
    render(<AiEngineSection />);
    expect(screen.getByTestId(AiEngineSectionTestId.Providers)).toHaveTextContent("openai");
    expect(screen.queryByTestId(AiEngineSectionTestId.NoProviders)).not.toBeInTheDocument();
  });

  it("a 401 shows the operator-token notice with a link; the switch stays on the server value", () => {
    setError = { status: 401 };
    render(<AiEngineSection />);
    expect(screen.getByTestId(OperatorTokenNoticeTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(OperatorTokenNoticeTestId.Link)).toHaveAttribute(
      "href",
      "/system/settings/general",
    );
    expect(family(/^Claude/)).toHaveAttribute("aria-checked", "true"); // modelFamily default
  });

  it("any other failure shows the generic message, not the token notice", () => {
    setError = { status: 500 };
    render(<AiEngineSection />);
    expect(screen.queryByTestId(OperatorTokenNoticeTestId.Root)).not.toBeInTheDocument();
  });

  it("hides the picker when opencode is not installed", () => {
    engines = [opencode({ available: false, version: undefined })];
    render(<AiEngineSection />);
    expect(screen.queryByTestId("dropdown-trigger")).not.toBeInTheDocument();
  });
});
