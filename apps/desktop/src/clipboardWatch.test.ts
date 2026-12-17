import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIPBOARD_HEADER,
  MAX_LINKS_PER_PASTE,
  type SendResult,
  createClipboardSecret,
  createClipboardWatcher,
  extractSupportedLinks,
  fetchWatchSettings,
  refreshWatchOnConfigChange,
  sendClipboardLinks,
} from "./clipboardWatch";

const HOSTS = ["webshare.cz", "www.webshare.cz", "fastshare.cloud"];
const WS = (id: string) => `https://webshare.cz/file/${id}/x.mkv`;

describe("extractSupportedLinks", () => {
  it("takes every https link on a provider host, one per line or whitespace separated", () => {
    const text = `${WS("a")}\n  ${WS("b")} https://fastshare.cloud/35/a.tgz\tand ${WS("c")}.`;
    expect(extractSupportedLinks(text, HOSTS)).toEqual([
      WS("a"),
      WS("b"),
      "https://fastshare.cloud/35/a.tgz",
      WS("c"),
    ]);
  });

  it("drops everything else: other hosts, http, look-alike hosts, credentials, prose", () => {
    for (const text of [
      "https://example.com/secret?token=hunter2",
      "http://webshare.cz/file/a/x",
      "https://webshare.cz.evil.example/file/a/x",
      "https://evil.example/https://webshare.cz/file/a/x",
      "https://user:pw@webshare.cz/file/a/x",
      "my password is hunter2",
      "ftp://webshare.cz/file/a/x",
      "",
    ])
      expect(extractSupportedLinks(text, HOSTS), text).toEqual([]);
  });

  it("strips the punctuation prose puts around a link, and de-duplicates", () => {
    expect(extractSupportedLinks(`(${WS("a")}), <${WS("a")}> "${WS("b")}"`, HOSTS)).toEqual([
      WS("a"),
      WS("b"),
    ]);
  });

  it("finds links inside Markdown, HTML, labels and emphasis", () => {
    const a = WS("a");
    const b = WS("b");
    const c = WS("c");
    const d = WS("d");
    expect(extractSupportedLinks(`[film](${a}) and [other](${b}).`, HOSTS)).toEqual([a, b]);
    expect(extractSupportedLinks(`<a href="${a}">x</a><a href='${b}'>y</a>`, HOSTS)).toEqual([
      a,
      b,
    ]);
    expect(extractSupportedLinks(`link:${a} odkaz:${b}, ${c}`, HOSTS)).toEqual([a, b, c]);
    expect(extractSupportedLinks(`**${c}**\n\`${d}\``, HOSTS)).toEqual([c, d]);
    expect(extractSupportedLinks(`[${a}]`, HOSTS)).toEqual([a]);
  });

  it("keeps a closing bracket that belongs to the link, drops one that does not", () => {
    const balanced = "https://webshare.cz/file/ab/Film_(2020).mkv";
    expect(extractSupportedLinks(`see ${balanced}`, HOSTS)).toEqual([balanced]);
    expect(extractSupportedLinks(`(see ${balanced})`, HOSTS)).toEqual([balanced]);
    expect(extractSupportedLinks(`[x](${balanced})`, HOSTS)).toEqual([balanced]);
    expect(extractSupportedLinks(`${WS("a")}).`, HOSTS)).toEqual([WS("a")]);
    expect(extractSupportedLinks(`${WS("a")}!?...`, HOSTS)).toEqual([WS("a")]);
  });

  it("does not take a host out of the middle of another link", () => {
    expect(
      extractSupportedLinks("https://evil.example/?u=https://webshare.cz/file/a/x", HOSTS),
    ).toEqual([]);
    expect(extractSupportedLinks("https://webshare.cz@evil.example/file/a/x", HOSTS)).toEqual([]);
  });

  it("caps one paste, and ignores an absurdly long text and absurdly long links", () => {
    const many = Array.from({ length: 80 }, (_, i) => WS(`f${i}`)).join("\n");
    expect(extractSupportedLinks(many, HOSTS)).toHaveLength(MAX_LINKS_PER_PASTE);
    expect(extractSupportedLinks(`${WS("a")} ${"x".repeat(500_000)}`, HOSTS)).toEqual([]);
    expect(extractSupportedLinks(`${WS("a".repeat(3000))}`, HOSTS)).toEqual([]);
  });

  it("matches nothing while no provider host is known", () => {
    expect(extractSupportedLinks(WS("a"), [])).toEqual([]);
  });
});

describe("createClipboardWatcher", () => {
  function setup(
    opts: { enabled?: boolean; send?: (urls: string[]) => Promise<SendResult | void> } = {},
  ) {
    const state = { text: "", enabled: opts.enabled ?? true, now: 0 };
    const read = vi.fn(() => state.text);
    const send = vi.fn(opts.send ?? (async () => undefined));
    const settings = vi.fn(async () => ({ enabled: state.enabled, hosts: HOSTS }));
    const watcher = createClipboardWatcher({
      readText: read,
      settings,
      send,
      now: () => state.now,
      settingsTtlMs: 10_000,
    });
    return { state, read, send, settings, watcher };
  }

  it("never touches the clipboard while the setting is off", async () => {
    const { state, read, send, watcher } = setup({ enabled: false });
    state.text = WS("a");
    await watcher.poll();
    await watcher.poll();
    expect(read).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a copied supported link once, not again until the clipboard changes", async () => {
    const { state, send, watcher } = setup();
    state.text = "something old";
    await watcher.poll();
    state.text = `${WS("a")}\n${WS("b")}`;
    await watcher.poll();
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith([WS("a"), WS("b")]);
    state.text = WS("c");
    await watcher.poll();
    expect(send).toHaveBeenLastCalledWith([WS("c")]);
  });

  it("does not collect what was already on the clipboard when the watch came on", async () => {
    const { state, send, watcher } = setup();
    state.text = WS("old");
    await watcher.poll();
    expect(send).not.toHaveBeenCalled();
  });

  it("primes again after the setting was off, so an old copy is not collected on re-enable", async () => {
    const { state, send, watcher } = setup();
    await watcher.poll();
    state.enabled = false;
    state.now += 20_000;
    state.text = WS("while-off");
    await watcher.poll();
    state.enabled = true;
    state.now += 20_000;
    await watcher.poll();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing for text with no supported link, and keeps no part of it", async () => {
    const { state, send, watcher } = setup();
    await watcher.poll();
    state.text = "bank login: https://bank.example/?session=SECRET-SESSION hunter2";
    await watcher.poll();
    expect(send).not.toHaveBeenCalled();
    const kept = JSON.stringify(watcher, (_k, v: unknown) => (typeof v === "function" ? 0 : v));
    expect(kept).not.toMatch(/hunter2|SECRET-SESSION|bank/);
  });

  it("sends only the supported links of a mixed text", async () => {
    const { state, send, watcher } = setup();
    await watcher.poll();
    state.text = `note to self hunter2 ${WS("a")} https://example.com/private`;
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/hunter2|example\.com|note/);
  });

  it("retries a failed send on the next poll, then gives up on that text", async () => {
    let fail = true;
    const { state, send, watcher } = setup({
      send: async () => {
        if (fail) throw new Error("API down");
      },
    });
    await watcher.poll();
    state.text = WS("a");
    await watcher.poll();
    await watcher.poll();
    fail = false;
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(3);
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("does not mark a text handled while the collector is full: it retries later, with a growing pause", async () => {
    let full = 1;
    const { state, send, watcher } = setup({ send: async () => ({ full }) });
    await watcher.poll();
    state.text = WS("a");
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(1);
    // Polls inside the pause do not hammer the API.
    state.now += 5_000;
    await watcher.poll();
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(1);
    state.now += 30_000;
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(2);
    // The second pause is longer than the first.
    state.now += 31_000;
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(2);
    state.now += 60_000;
    full = 0;
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(3);
    // Room again: handled, not sent a fourth time.
    state.now += 600_000;
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("a new clipboard text is looked at at once, even in the pause of a full collector", async () => {
    const { state, send, watcher } = setup({ send: async () => ({ full: 1 }) });
    await watcher.poll();
    state.text = WS("a");
    await watcher.poll();
    state.text = WS("b");
    await watcher.poll();
    expect(send).toHaveBeenLastCalledWith([WS("b")]);
  });

  it("stops retrying a text the API keeps refusing", async () => {
    const { state, send, watcher } = setup({
      send: async () => {
        throw new Error("409");
      },
    });
    await watcher.poll();
    state.text = WS("a");
    for (let i = 0; i < 10; i++) await watcher.poll();
    expect(send.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("counts failures per clipboard text: a new text gets its own tries", async () => {
    const { state, send, watcher } = setup({
      send: async () => {
        throw new Error("API down");
      },
    });
    await watcher.poll();
    state.text = WS("a");
    await watcher.poll();
    await watcher.poll();
    expect(send).toHaveBeenCalledTimes(2);
    state.text = WS("b");
    for (let i = 0; i < 6; i++) await watcher.poll();
    // Two for "a", then the full three for "b".
    expect(send).toHaveBeenCalledTimes(5);
  });

  it("re-reads the setting only after its time to live, and keeps the last one when it cannot", async () => {
    const { state, settings, watcher } = setup();
    await watcher.poll();
    await watcher.poll();
    expect(settings).toHaveBeenCalledTimes(1);
    state.now += 10_001;
    settings.mockRejectedValueOnce(new Error("offline"));
    await watcher.poll();
    expect(settings).toHaveBeenCalledTimes(2);
    state.text = WS("a");
    await watcher.poll();
    // Still on (last known): primed already, so a new copy is collected.
    expect(settings).toHaveBeenCalledTimes(3);
  });

  it("survives a clipboard that cannot be read: no rejection, and it keeps watching", async () => {
    const { state, read, send, watcher } = setup();
    await watcher.poll();
    read.mockImplementationOnce(() => {
      throw new Error(`pasteboard failed on ${WS("secret")}`);
    });
    await expect(watcher.poll()).resolves.toBeUndefined();
    state.text = WS("a");
    await watcher.poll();
    expect(send).toHaveBeenCalledWith([WS("a")]);
  });

  it("reads the setting again right away after `refreshSettings`, not only after the time to live", async () => {
    const { state, read, settings, watcher } = setup();
    await watcher.poll();
    expect(settings).toHaveBeenCalledTimes(1);
    state.enabled = false;
    watcher.refreshSettings();
    read.mockClear();
    await watcher.poll();
    expect(settings).toHaveBeenCalledTimes(2);
    // Off at once: the clipboard is not read again.
    expect(read).not.toHaveBeenCalled();
  });

  it("does not overlap two polls", async () => {
    let release: () => void = () => undefined;
    const { state, send, watcher } = setup({
      send: () => new Promise<void>((resolve) => (release = resolve)),
    });
    await watcher.poll();
    state.text = WS("a");
    const first = watcher.poll();
    await watcher.poll();
    release();
    await first;
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("refreshWatchOnConfigChange", () => {
  type Listener = (details: { method: string; statusCode: number }) => void;
  function fakeSession() {
    let listener: Listener | undefined;
    let filter: { urls: string[] } | undefined;
    const ses = {
      webRequest: {
        onCompleted: vi.fn((f: { urls: string[] }, l: Listener) => {
          filter = f;
          listener = l;
        }),
      },
    };
    return { ses, filter: () => filter, fire: (d: Parameters<Listener>[0]) => listener?.(d) };
  }

  it("refreshes the watch when the config was saved, and only then", () => {
    const { ses, filter, fire } = fakeSession();
    const refresh = vi.fn();
    refreshWatchOnConfigChange(ses as never, "http://localhost:4001", { refreshSettings: refresh });
    expect(filter()?.urls).toEqual(["http://localhost:4001/api/system/config*"]);
    fire({ method: "GET", statusCode: 200 });
    fire({ method: "PUT", statusCode: 401 });
    expect(refresh).not.toHaveBeenCalled();
    fire({ method: "PUT", statusCode: 200 });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("the desktop's calls to the API", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch(
    handler: (url: string, init: RequestInit) => unknown,
  ): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const body = handler(url, init);
      return { ok: true, status: 200, json: async () => body } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("a secret and its hash: only the hash goes to the API", () => {
    const { secret, hash } = createClipboardSecret();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(createHash("sha256").update(secret).digest("hex"));
    expect(createClipboardSecret().secret).not.toBe(secret);
  });

  it("sends links with the instance token and the desktop's secret", async () => {
    const f = stubFetch(() => ({ added: 1 }));
    await sendClipboardLinks("http://localhost:4001", "inst", "sec", [WS("a")]);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:4001/api/downloads/collector/clipboard");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      "x-zibby-instance-token": "inst",
      [CLIPBOARD_HEADER]: "sec",
      "content-type": "application/json",
    });
    expect(JSON.parse(String(init.body))).toEqual({ urls: [WS("a")] });
  });

  it("rejects when the API refuses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 409 }) as Response),
    );
    await expect(sendClipboardLinks("http://x", "i", "s", [WS("a")])).rejects.toThrow("409");
  });

  it("returns how many links the API refused for lack of room", async () => {
    stubFetch(() => ({ added: 1, duplicate: 0, unsupported: 0, full: 2 }));
    expect(await sendClipboardLinks("http://x", "i", "s", [WS("a")])).toEqual({ full: 2 });
    stubFetch(() => ({}));
    expect(await sendClipboardLinks("http://x", "i", "s", [WS("a")])).toEqual({ full: 0 });
  });

  it("reads the setting, and the provider hosts only while the watch is on", async () => {
    const f = stubFetch((url) =>
      url.endsWith("/api/system/config")
        ? { downloadClipboardWatch: true }
        : [{ linkHosts: ["webshare.cz"] }, { linkHosts: ["fastshare.cloud", "webshare.cz"] }],
    );
    expect(await fetchWatchSettings("http://x", "inst")).toEqual({
      enabled: true,
      hosts: ["webshare.cz", "fastshare.cloud"],
    });
    expect(f.mock.calls.map((c) => c[0])).toEqual([
      "http://x/api/system/config",
      "http://x/api/downloads/providers",
    ]);
    const off = stubFetch(() => ({ downloadClipboardWatch: false }));
    expect(await fetchWatchSettings("http://x", "inst")).toEqual({ enabled: false, hosts: [] });
    expect(off).toHaveBeenCalledTimes(1);
  });

  it("an unsupported clipboard text never reaches the network: a full pass through the real calls", async () => {
    const f = stubFetch((url) =>
      url.endsWith("/api/system/config")
        ? { downloadClipboardWatch: true }
        : [{ linkHosts: ["webshare.cz"] }],
    );
    let text = "";
    const watcher = createClipboardWatcher({
      readText: () => text,
      settings: () => fetchWatchSettings("http://x", "inst"),
      send: (urls) => sendClipboardLinks("http://x", "inst", "sec", urls),
    });
    await watcher.poll();
    text = "pw=hunter2 https://example.com/account?session=ABC123 plain text";
    await watcher.poll();
    text = `see ${WS("a")} and https://example.com/other`;
    await watcher.poll();
    const wire = JSON.stringify(f.mock.calls);
    expect(wire).not.toMatch(/hunter2|ABC123|plain text|example\.com|see /);
    const posts = f.mock.calls.filter(([, init]) => (init as RequestInit).method === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String((posts[0]?.[1] as RequestInit).body))).toEqual({ urls: [WS("a")] });
  });
});
