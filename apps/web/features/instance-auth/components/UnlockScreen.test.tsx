import userEvent from "@testing-library/user-event";
import { INSTANCE_TOKEN_ERROR_CODE } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cs from "../../../i18n/messages/cs.json";
import { renderWithProviders as render, screen } from "../../../test/render";
import { act } from "@testing-library/react";
import { INSTANCE_PROBE_TIMEOUT_MS, InstanceAuthGate } from "./InstanceAuthGate";
import { InstanceNoAnswerScreenTestId } from "./InstanceNoAnswerScreen";
import { UnlockScreen, UnlockScreenTestId } from "./UnlockScreen";

const RECOVERY = "cat ~/.config/zibby/instance-token";

const mutate = vi.fn();
let health: { data?: { instance?: { name: string | null } } } = {};
let mutation: { mutate: typeof mutate; isPending: boolean; isError: boolean; error: unknown } = {
  mutate,
  isPending: false,
  isError: false,
  error: null,
};
let session: { isPending: boolean; error: unknown } = { isPending: false, error: null };

vi.mock("../../health", () => ({ useHealthQuery: () => health }));
vi.mock("../mutations", () => ({ useCreateInstanceSessionMutation: () => mutation }));
const addMutate = vi.fn();
const addReset = vi.fn();
const switchMutate = vi.fn();
let bridge: {
  target: { mode: string; apiUrl: string; name: string | null } | null;
  instances: object | null;
} = {
  target: null,
  instances: null,
};
vi.mock("../../remote", () => ({
  useDesktopBridge: () => bridge,
  useAddInstanceMutation: () => ({ mutate: addMutate, reset: addReset, isPending: false }),
  useSwitchInstanceMutation: () => ({ mutate: switchMutate, isPending: false }),
}));
vi.mock("../queries", () => ({ useInstanceSessionQuery: () => session }));

beforeEach(() => {
  mutate.mockReset();
  addMutate.mockReset();
  switchMutate.mockReset();
  bridge = { target: null, instances: null };
  health = {};
  mutation = { mutate, isPending: false, isError: false, error: null };
  session = { isPending: false, error: null };
});

describe("UnlockScreen", () => {
  it("renders title, description and the machine name from health", () => {
    health = { data: { instance: { name: "Kancelář" } } };
    render(<UnlockScreen />);
    expect(screen.getByText(cs.instanceAuth.title)).toBeInTheDocument();
    expect(screen.getByText(cs.instanceAuth.description)).toBeInTheDocument();
    // The recovery path must not sit behind the gate (Settings is locked too).
    expect(screen.getByText(cs.instanceAuth.description)).toHaveTextContent(RECOVERY);
    expect(screen.getByTestId(UnlockScreenTestId.Machine)).toHaveTextContent("Počítač: Kancelář");
  });

  it("has no machine line without an instance name", () => {
    health = { data: { instance: { name: null } } };
    render(<UnlockScreen />);
    expect(screen.queryByTestId(UnlockScreenTestId.Machine)).toBeNull();
  });

  it("keeps submit disabled while the input is empty", () => {
    render(<UnlockScreen />);
    expect(screen.getByTestId(UnlockScreenTestId.Submit)).toBeDisabled();
  });

  it("submits the trimmed token in the header", async () => {
    render(<UnlockScreen />);
    await userEvent.type(screen.getByTestId(UnlockScreenTestId.Input), " tok ");
    await userEvent.click(screen.getByTestId(UnlockScreenTestId.Submit));
    expect(mutate).toHaveBeenCalledWith({ headers: { "x-zibby-instance-token": "tok" } });
  });

  it("shows the mismatch message only for an instance 401", () => {
    mutation = {
      mutate,
      isPending: false,
      isError: true,
      error: { status: 401, body: { message: "x", code: INSTANCE_TOKEN_ERROR_CODE } },
    };
    render(<UnlockScreen />);
    expect(screen.getByTestId(UnlockScreenTestId.Error)).toHaveTextContent(cs.instanceAuth.invalid);
    expect(screen.getByTestId(UnlockScreenTestId.Error)).toHaveTextContent(RECOVERY);
  });

  it.each([
    ["a network error", new TypeError("Failed to fetch")],
    ["a 503 (no token on the machine)", { status: 503, body: { message: "x" } }],
  ])("shows the generic failure, not the mismatch, on %s", (_label, error) => {
    mutation = { mutate, isPending: false, isError: true, error };
    render(<UnlockScreen />);
    expect(screen.getByTestId(UnlockScreenTestId.Error)).toHaveTextContent(cs.instanceAuth.failed);
  });
});

describe("UnlockScreen in remote mode (todo-40)", () => {
  beforeEach(() => {
    bridge = {
      target: { mode: "remote", apiUrl: "https://home.ts.net:8443", name: "Home Mac" },
      instances: {},
    };
  });

  it("names the remote and hands the token to the bridge, never the session mutation", async () => {
    render(<UnlockScreen />);
    expect(
      screen.getByText("Home Mac už uložený token nepřijímá. Vlož jeho aktuální token."),
    ).toBeInTheDocument();
    const input = screen.getByTestId(UnlockScreenTestId.Input);
    await userEvent.type(input, " tok ");
    await userEvent.click(screen.getByTestId(UnlockScreenTestId.Submit));
    expect(addMutate).toHaveBeenCalledWith(
      { apiUrl: "https://home.ts.net:8443", token: "tok" },
      expect.anything(),
    );
    expect(mutate).not.toHaveBeenCalled();
    expect(input).toHaveValue("");
  });

  it("Back switches to this computer", async () => {
    render(<UnlockScreen />);
    await userEvent.click(screen.getByTestId(UnlockScreenTestId.Back));
    expect(switchMutate).toHaveBeenCalledWith(null);
  });

  it("shows the bridge error and clears the mutation (the token) afterwards", async () => {
    addMutate.mockImplementation((_v, o) => {
      o.onSuccess({ ok: false, error: "token" });
      o.onSettled();
    });
    render(<UnlockScreen />);
    await userEvent.type(screen.getByTestId(UnlockScreenTestId.Input), "tok");
    await userEvent.click(screen.getByTestId(UnlockScreenTestId.Submit));
    expect(screen.getByTestId(UnlockScreenTestId.Error)).toHaveTextContent(cs.remote.error.token);
    expect(addReset).toHaveBeenCalled();
  });

  it("local mode has no Back button", () => {
    bridge = { target: null, instances: null };
    render(<UnlockScreen />);
    expect(screen.queryByTestId(UnlockScreenTestId.Back)).toBeNull();
  });
});

describe("InstanceAuthGate", () => {
  const app = <span data-testid="app">app</span>;

  it("renders the unlock screen, not the app, on an instance 401", () => {
    session = {
      isPending: false,
      error: { status: 401, body: { message: "x", code: INSTANCE_TOKEN_ERROR_CODE } },
    };
    render(<InstanceAuthGate>{app}</InstanceAuthGate>);
    expect(screen.getByTestId(UnlockScreenTestId.Root)).toBeInTheDocument();
    expect(screen.queryByTestId("app")).toBeNull();
  });

  it("renders the app when the session check succeeds", () => {
    render(<InstanceAuthGate>{app}</InstanceAuthGate>);
    expect(screen.getByTestId("app")).toBeInTheDocument();
    expect(screen.queryByTestId(UnlockScreenTestId.Root)).toBeNull();
  });

  it("renders the app on a network error (the offline UI applies)", () => {
    session = { isPending: false, error: new TypeError("Failed to fetch") };
    render(<InstanceAuthGate>{app}</InstanceAuthGate>);
    expect(screen.getByTestId("app")).toBeInTheDocument();
  });

  it("renders nothing while the session check is pending", () => {
    session = { isPending: true, error: null };
    render(<InstanceAuthGate>{app}</InstanceAuthGate>);
    expect(screen.queryByTestId("app")).toBeNull();
    expect(screen.queryByTestId(UnlockScreenTestId.Root)).toBeNull();
    expect(screen.queryByTestId(InstanceNoAnswerScreenTestId.Root)).toBeNull();
  });

  describe("when the probe gets no answer (todo-40)", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

    it("shows the no-answer screen with Back to this computer in remote mode", () => {
      session = { isPending: true, error: null };
      bridge = {
        target: { mode: "remote", apiUrl: "https://home.ts.net:8443", name: "Home Mac" },
        instances: {},
      };
      render(<InstanceAuthGate>{app}</InstanceAuthGate>);
      wait(INSTANCE_PROBE_TIMEOUT_MS - 1);
      expect(screen.queryByTestId(InstanceNoAnswerScreenTestId.Root)).toBeNull();
      wait(1);
      expect(screen.getByTestId(InstanceNoAnswerScreenTestId.Root)).toHaveTextContent(
        "Home Mac neodpověděl včas.",
      );
      expect(screen.queryByTestId("app")).toBeNull();
      act(() => screen.getByTestId(InstanceNoAnswerScreenTestId.Back).click());
      expect(switchMutate).toHaveBeenCalledWith(null);
    });

    it("has no Back in local mode", () => {
      session = { isPending: true, error: null };
      render(<InstanceAuthGate>{app}</InstanceAuthGate>);
      wait(INSTANCE_PROBE_TIMEOUT_MS);
      expect(screen.getByTestId(InstanceNoAnswerScreenTestId.Root)).toHaveTextContent(
        cs.instanceAuth.noAnswer,
      );
      expect(screen.queryByTestId(InstanceNoAnswerScreenTestId.Back)).toBeNull();
    });
  });
});
