import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({}));

const {
  activeInstance,
  emptyRemoteStore,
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

  it("lets a subFrame load only GET, even from a trusted frame", () => {
    expect(
      inject({
        url: at("/api/files/a"),
        method: "GET",
        resourceType: "subFrame",
        frameOrigin: WEB,
      }),
    ).toBe(true);
    expect(
      inject({ url: at("/api/tasks"), method: "POST", resourceType: "subFrame", frameOrigin: WEB }),
    ).toBe(false);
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
