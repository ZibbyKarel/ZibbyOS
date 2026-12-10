import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));

const {
  activeInstance,
  emptyRemoteStore,
  installInstanceAuth,
  installRemoteAuth,
  loadRemoteStore,
  normalizeApiUrl,
  saveRemoteStore,
  shouldInjectToken,
  upsertInstance,
  verifyInstance,
} = await import("./remote");

/** Reversible and visibly not the plaintext. */
const codec = {
  encrypt: (s: string) => Buffer.from(`enc:${s}`).toString("base64"),
  decrypt: (s: string) => {
    const plain = Buffer.from(s, "base64").toString();
    if (!plain.startsWith("enc:")) throw new Error("bad ciphertext");
    return plain.slice(4);
  },
};

const ID = "6f1c2a4e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";

describe("normalizeApiUrl", () => {
  it("keeps only the origin of an http(s) URL", () => {
    expect(normalizeApiUrl("https://home.ts.net:8443/x?y")).toBe("https://home.ts.net:8443");
    expect(normalizeApiUrl("  http://127.0.0.1:3333/  ")).toBe("http://127.0.0.1:3333");
  });

  it("rejects other schemes, userinfo and garbage", () => {
    for (const bad of ["ftp://a", "javascript:alert(1)", "https://u:p@a", "nope", ""]) {
      expect(normalizeApiUrl(bad)).toBeNull();
    }
  });
});

describe("verifyInstance", () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("sends the instance header, refuses redirects and names the instance by hostname", async () => {
    const fetchImpl = vi.fn(async () => json(200, { id: ID, name: null, hostname: "h" }));
    const result = await verifyInstance("https://home.ts.net:8443", "tok", fetchImpl);
    expect(result).toEqual({ ok: true, instanceId: ID, name: "h" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://home.ts.net:8443/api/machine/identity");
    expect(init.redirect).toBe("error");
    expect((init.headers as Record<string, string>)["x-zibby-instance-token"]).toBe("tok");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("prefers the operator-given name", async () => {
    const fetchImpl = vi.fn(async () => json(200, { id: ID, name: "Home Mac", hostname: "h" }));
    expect(await verifyInstance("http://a", "t", fetchImpl)).toEqual({
      ok: true,
      instanceId: ID,
      name: "Home Mac",
    });
  });

  it("maps a 401 to token", async () => {
    const fetchImpl = vi.fn(async () => json(401, { code: "instance-token-required" }));
    expect(await verifyInstance("http://a", "t", fetchImpl)).toEqual({ ok: false, error: "token" });
  });

  it("maps a thrown fetch, another status or a malformed body to unreachable", async () => {
    const thrown = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await verifyInstance("http://a", "t", thrown)).toEqual({
      ok: false,
      error: "unreachable",
    });
    for (const res of [
      json(500, {}),
      json(200, { id: ID, name: null }),
      json(200, { id: 5, name: null, hostname: "h" }),
      json(200, [1]),
      new Response("not json", { status: 200 }),
    ]) {
      expect(
        await verifyInstance(
          "http://a",
          "t",
          vi.fn(async () => res),
        ),
      ).toEqual({
        ok: false,
        error: "unreachable",
      });
    }
  });
});

describe("remote store", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "remote-store-"));
    file = path.join(dir, "remote-instances.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("round-trips with mode 0600 and never stores the plaintext token", () => {
    const store = upsertInstance(
      { ...emptyRemoteStore(), active: ID, local: { instanceId: "local", name: "Work Mac" } },
      { instanceId: ID, name: "Home", apiUrl: "https://home.ts.net:8443", token: "secret-token" },
      codec,
    );
    saveRemoteStore(file, store);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadRemoteStore(file)).toEqual(store);
    expect(readFileSync(file, "utf8")).not.toContain("secret-token");
  });

  it("re-applies 0600 to an existing file", () => {
    writeFileSync(file, "{}", { mode: 0o644 });
    saveRemoteStore(file, emptyRemoteStore());
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("gives an empty store for a missing, corrupt or misshapen file", () => {
    expect(loadRemoteStore(file)).toEqual(emptyRemoteStore());
    for (const bad of ["{not json", "[]", '{"instances":5}', "null"]) {
      writeFileSync(file, bad);
      expect(loadRemoteStore(file)).toEqual(emptyRemoteStore());
    }
  });

  it("drops an entry whose apiUrl doesn't parse and keeps the rest", () => {
    const good = { instanceId: ID, name: "Home", apiUrl: "https://home.ts.net:8443", token: "c" };
    const bad = { ...good, instanceId: "x", apiUrl: "not a url" };
    writeFileSync(file, JSON.stringify({ active: ID, local: null, instances: [bad, good] }));
    expect(loadRemoteStore(file).instances).toEqual([good]);
  });

  it("upserts by instanceId without duplicating", () => {
    let store = upsertInstance(
      emptyRemoteStore(),
      { instanceId: ID, name: "Old", apiUrl: "http://a", token: "t1" },
      codec,
    );
    store = upsertInstance(
      store,
      { instanceId: ID, name: "New", apiUrl: "http://b", token: "t2" },
      codec,
    );
    expect(store.instances).toHaveLength(1);
    expect(store.instances[0]).toMatchObject({ instanceId: ID, name: "New", apiUrl: "http://b" });
    expect(codec.decrypt(store.instances[0]!.token)).toBe("t2");
  });

  it("resolves the active instance, or null for a missing id or a failed decrypt", () => {
    const store = upsertInstance(
      emptyRemoteStore(),
      { instanceId: ID, name: "Home", apiUrl: "http://a", token: "t" },
      codec,
    );
    expect(activeInstance({ ...store, active: ID }, codec)).toEqual({
      instanceId: ID,
      name: "Home",
      apiUrl: "http://a",
      token: "t",
    });
    expect(activeInstance(store, codec)).toBeNull();
    expect(activeInstance({ ...store, active: "unknown" }, codec)).toBeNull();
    const throwing = {
      ...codec,
      decrypt: () => {
        throw new Error("keychain");
      },
    };
    expect(activeInstance({ ...store, active: ID }, throwing)).toBeNull();
  });
});

describe("shouldInjectToken", () => {
  const REMOTE = "https://home.ts.net:8443";
  const WEB = "http://localhost:4000";
  const at = (p: string) => `${REMOTE}${p}`;
  const inject = (d: Parameters<typeof shouldInjectToken>[0]) => shouldInjectToken(d, REMOTE, WEB);

  it("injects for requests from the web or the remote origin", () => {
    expect(
      inject({ url: at("/api/tasks"), method: "POST", resourceType: "xhr", frameOrigin: WEB }),
    ).toBe(true);
    expect(
      inject({ url: at("/api/x"), method: "GET", resourceType: "image", frameOrigin: REMOTE }),
    ).toBe(true);
  });

  it("injects for a top-level GET navigation only", () => {
    expect(inject({ url: at("/api/files/a"), method: "GET", resourceType: "mainFrame" })).toBe(
      true,
    );
    expect(inject({ url: at("/api/tasks"), method: "POST", resourceType: "mainFrame" })).toBe(
      false,
    );
    expect(
      inject({
        url: at("/api/tasks"),
        method: "POST",
        resourceType: "mainFrame",
        frameOrigin: WEB,
      }),
    ).toBe(false);
  });

  it("never injects for a foreign frame", () => {
    const evil = "https://evil.example";
    for (const d of [
      { url: at("/api/tasks"), method: "POST", resourceType: "subFrame", frameOrigin: evil },
      { url: at("/api/files/a"), method: "GET", resourceType: "subFrame", frameOrigin: evil },
      { url: at("/api/tasks"), method: "POST", resourceType: "xhr", frameOrigin: evil },
      { url: at("/api/tasks"), method: "GET", resourceType: "xhr" },
      { url: at("/api/files/a"), method: "GET", resourceType: "subFrame" },
    ]) {
      expect(inject(d)).toBe(false);
    }
  });

  it("judges a subFrame by its embedder, GET only", () => {
    const evil = "https://evil.example";
    // Electron reports the navigating child as the frame: "null" for a sandbox="" preview.
    const preview = { url: at("/api/files/a"), resourceType: "subFrame", frameOrigin: "null" };
    expect(inject({ ...preview, method: "GET", parentOrigin: WEB })).toBe(true);
    expect(inject({ ...preview, method: "GET", parentOrigin: REMOTE })).toBe(true);
    expect(inject({ ...preview, method: "POST", parentOrigin: WEB })).toBe(false);
    // A foreign frame's nested remote iframe: the child inherits evil's origin, its top is the web.
    expect(inject({ ...preview, method: "GET", frameOrigin: evil, parentOrigin: evil })).toBe(
      false,
    );
    // The child's own (inherited) origin never counts.
    expect(inject({ ...preview, method: "GET", frameOrigin: WEB })).toBe(false);
    expect(inject({ ...preview, method: "GET", parentOrigin: "null" })).toBe(false);
  });

  it("never injects for another origin", () => {
    for (const url of [
      "https://home.ts.net:8444/api/tasks",
      "https://home.ts.net.evil.com/api/tasks",
      "http://home.ts.net:8443/api/tasks",
      "not a url",
    ]) {
      expect(inject({ url, method: "GET", resourceType: "xhr", frameOrigin: WEB })).toBe(false);
    }
  });
});

describe("installRemoteAuth", () => {
  const REMOTE = "https://home.ts.net:8443";
  const WEB = "http://localhost:4000";
  type Details = {
    url: string;
    method: string;
    resourceType: string;
    requestHeaders: Record<string, string>;
    frame?: { origin: string; parent?: { origin: string } | null } | null;
  };
  type Listener = (
    d: Details,
    cb: (r: { requestHeaders?: Record<string, string> }) => void,
  ) => void;

  function install() {
    let filter: unknown;
    let listener: Listener | undefined;
    const ses = {
      webRequest: {
        onBeforeSendHeaders: (f: unknown, l: Listener) => {
          filter = f;
          listener = l;
        },
      },
    };
    installRemoteAuth(ses as never, `${REMOTE}/ignored/path`, "tok", WEB);
    const send = (d: Details) => {
      const cb = vi.fn();
      listener!(d, cb);
      expect(cb).toHaveBeenCalledTimes(1);
      return (cb.mock.calls[0]![0] as { requestHeaders: Record<string, string> }).requestHeaders;
    };
    return { filter, send };
  }

  it("sees every request, so redirect hops reach the listener too", () => {
    expect(install().filter).toEqual({ urls: ["<all_urls>"] });
  });

  it("adds the header for the exact origin from a trusted frame, keeping other headers", () => {
    const { send } = install();
    const headers = send({
      url: `${REMOTE}/api/tasks`,
      method: "POST",
      resourceType: "xhr",
      requestHeaders: { Accept: "application/json" },
      frame: { origin: WEB },
    });
    expect(headers).toEqual({ Accept: "application/json", "x-zibby-instance-token": "tok" });
  });

  it("strips the header (any case) from a foreign origin and a redirect hop off the remote", () => {
    const { send } = install();
    for (const url of ["https://evil.example/x", "https://home.ts.net:8444/landing"]) {
      const headers = send({
        url,
        method: "GET",
        resourceType: "xhr",
        requestHeaders: { "X-Zibby-Instance-Token": "tok", Accept: "*/*" },
        frame: { origin: WEB },
      });
      expect(headers).toEqual({ Accept: "*/*" });
    }
  });

  it("strips it from a disallowed remote request and survives a disposed frame", () => {
    const { send } = install();
    const disposed = {
      get origin(): string {
        throw new Error("Render frame was disposed");
      },
    };
    const headers = send({
      url: `${REMOTE}/api/tasks`,
      method: "GET",
      resourceType: "xhr",
      requestHeaders: { "x-zibby-instance-token": "stale" },
      frame: disposed,
    });
    expect(headers).toEqual({});
  });
});

describe("installInstanceAuth (local mode: header for the exact API origin, no cookie)", () => {
  const API = "http://localhost:4333";
  const WEB = "http://localhost:4000";

  it("drops the legacy port-agnostic cookie and injects the token only for the API port", async () => {
    let listener:
      | ((
          d: {
            url: string;
            method: string;
            resourceType: string;
            requestHeaders: Record<string, string>;
            frame?: { origin: string } | null;
          },
          cb: (r: { requestHeaders: Record<string, string> }) => void,
        ) => void)
      | undefined;
    const remove = vi.fn(async () => undefined);
    const ses = {
      cookies: { remove },
      webRequest: { onBeforeSendHeaders: (_f: unknown, l: typeof listener) => (listener = l) },
    };
    await installInstanceAuth(ses as never, API, "tok", WEB);
    expect(remove).toHaveBeenCalledWith(`${API}/api`, "zibby_instance");
    const headersFor = (url: string) => {
      let out: Record<string, string> = {};
      listener!(
        { url, method: "GET", resourceType: "image", requestHeaders: {}, frame: { origin: WEB } },
        (r) => (out = r.requestHeaders),
      );
      return out;
    };
    expect(headersFor(`${API}/api/agents`)).toEqual({ "x-zibby-instance-token": "tok" });
    // An agent-run listener on another localhost port gets nothing (the cookie went to it).
    expect(headersFor("http://localhost:5555/api/x")).toEqual({});
  });

  it("without a token only drops the cookie", async () => {
    const remove = vi.fn(async () => undefined);
    const onBeforeSendHeaders = vi.fn();
    await installInstanceAuth(
      { cookies: { remove }, webRequest: { onBeforeSendHeaders } } as never,
      API,
      null,
      WEB,
    );
    expect(remove).toHaveBeenCalledWith(`${API}/api`, "zibby_instance");
    expect(onBeforeSendHeaders).not.toHaveBeenCalled();
  });
});
