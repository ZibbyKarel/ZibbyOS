import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DownloadAccountStatus } from "@zibby/contracts";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../../i18n/messages/cs.json";
import { AppearanceProvider } from "../../../state/appearance";
import {
  DownloadAccountsPanel,
  DownloadAccountsPanelTestId as Id,
  downloadAccountPanelId,
} from "./DownloadAccountsPanel";

vi.mock("../../settings/draft/SettingsDraftProvider", () => ({
  useSettingsReadOnly: () => false,
}));

// `state/api` reads the base URL when it is imported.
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = "http://api.test";
});

const SECRET = "correct-horse-battery";

const status = (patch: Partial<DownloadAccountStatus> = {}): DownloadAccountStatus => ({
  providerId: "webshare",
  providerName: "Webshare",
  state: "none",
  accountType: null,
  mode: "anonymous",
  lastError: null,
  checkedAt: null,
  resume: "unverified",
  ...patch,
});

let account = status();
let reply = 200;
const requests: { method: string; url: string; body: string }[] = [];
let client: QueryClient;

beforeEach(() => {
  account = status();
  reply = 200;
  requests.length = 0;
  // The real hooks and client over a fake network, so the caches are the real ones.
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    requests.push({ method, url: String(input), body: String(init.body ?? "") });
    const list = method === "GET";
    const code = list ? 200 : reply;
    const body = list ? [account] : code === 200 ? account : { message: "English text" };
    return new Response(JSON.stringify(body), {
      status: code,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = () => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <AppearanceProvider>
      <NextIntlClientProvider locale="cs" messages={messages}>
        <QueryClientProvider client={client}>
          <DownloadAccountsPanel />
        </QueryClientProvider>
      </NextIntlClientProvider>
    </AppearanceProvider>,
  );
};

const submit = async () => {
  await userEvent.type(await screen.findByTestId(Id.Username), "operator");
  await userEvent.type(screen.getByTestId(Id.Password), SECRET);
  await userEvent.click(screen.getByTestId(Id.Save));
};

/** Everything TanStack keeps, as one string. */
const kept = () =>
  JSON.stringify([
    client
      .getQueryCache()
      .getAll()
      .map((q) => [q.queryKey, q.state.data]),
    client
      .getMutationCache()
      .getAll()
      .map((m) => m.state.variables),
  ]);

describe("DownloadAccountsPanel", () => {
  it("gives every provider's panel its own id, the one the settings navigation points at", async () => {
    show();
    await screen.findByTestId(Id.State);
    expect(downloadAccountPanelId("webshare")).toBe("download-account-webshare");
    expect(downloadAccountPanelId("fastshare")).not.toBe(downloadAccountPanelId("webshare"));
    expect(document.getElementById(downloadAccountPanelId("webshare"))).not.toBeNull();
  });

  it("says the account is optional and what is stored", async () => {
    show();
    expect(await screen.findByTestId(Id.State)).toHaveTextContent("Nenastaven");
    expect(screen.getByText(/Účet je nepovinný/)).toBeInTheDocument();
    expect(screen.getByText(/otisk \(digest\)/)).toBeInTheDocument();
    expect(screen.getByTestId(Id.Password)).toHaveAttribute("type", "password");
    expect(screen.queryByTestId(Id.Remove)).not.toBeInTheDocument();
  });

  it("sends the password once, in the body only, and keeps no copy", async () => {
    show();
    await submit();
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0));
    const put = requests.filter((r) => r.method === "PUT");
    expect(put).toHaveLength(1);
    expect(put[0]?.url).toContain("/api/downloads/accounts/webshare/credentials");
    expect(put[0]?.url).not.toContain(SECRET);
    expect(put[0]?.body).toContain(SECRET);
    expect(screen.getByTestId(Id.Password)).toHaveValue("");
    expect(kept()).not.toContain(SECRET);
  });

  it.each([
    [422, "Přihlášení odmítnuto"],
    [502, "nepodařilo dokončit"],
    [409, "hlavní instance"],
  ])("explains %s without the server's text, still keeping no copy", async (code, text) => {
    reply = code;
    show();
    await submit();
    expect(await screen.findByTestId(Id.Problem)).toHaveTextContent(text);
    expect(screen.queryByText("English text")).not.toBeInTheDocument();
    expect(screen.getByTestId(Id.Password)).toHaveValue("");
    await waitFor(() => expect(kept()).not.toContain(SECRET));
  });

  it("shows the last error while downloads run without the account", async () => {
    account = status({
      state: "invalid-credentials",
      lastError: {
        reason: "invalid-credentials",
        message: "English text",
        at: "2026-12-01T10:00:00.000Z",
      },
    });
    show();
    expect(await screen.findByTestId(Id.LastError)).toHaveTextContent("odmítl jméno nebo heslo");
    expect(screen.queryByText("English text")).not.toBeInTheDocument();
  });

  it("asks before removing", async () => {
    account = status({ state: "logged-in", mode: "account", accountType: "free" });
    show();
    await userEvent.click(await screen.findByTestId(Id.Remove));
    expect(requests.some((r) => r.method === "DELETE")).toBe(false);
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Odebrat účet" }));
    await waitFor(() => expect(requests.some((r) => r.method === "DELETE")).toBe(true));
  });

  it("tests the stored login", async () => {
    account = status({ state: "unchecked", mode: "account" });
    show();
    await userEvent.click(await screen.findByTestId(Id.Test));
    await waitFor(() => expect(requests.some((r) => r.url.endsWith("/webshare/test"))).toBe(true));
  });
});
