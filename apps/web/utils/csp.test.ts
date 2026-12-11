import { describe, expect, it } from "vitest";
import { type CspEnv, contentSecurityPolicy, cspHeaderName } from "./csp";

/** `directive` → its source list. */
function directives(env: CspEnv): Record<string, string[]> {
  return Object.fromEntries(
    contentSecurityPolicy(env)
      .split("; ")
      .map((d) => {
        const [name = "", ...sources] = d.split(" ");
        return [name, sources];
      }),
  );
}

const DESKTOP: CspEnv = {
  NODE_ENV: "production",
  NEXT_PUBLIC_API_URL: "http://localhost:4333",
  NEXT_PUBLIC_REMOTE_API_URL: "",
  NEXT_PUBLIC_CANVAS_URL: "http://localhost:4334",
  NEXT_PUBLIC_REMOTE_CANVAS_URL: "",
};

describe("contentSecurityPolicy", () => {
  it("defaults to self only, no eval outside dev, no bare wildcards", () => {
    const d = directives({});
    expect(d["connect-src"]).toEqual(["'self'"]);
    expect(d["frame-src"]).toEqual(["'self'"]);
    expect(d["script-src"]).toEqual(["'self'", "'unsafe-inline'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    const all = Object.values(d).flat();
    expect(all).not.toContain("*");
    expect(all).not.toContain("https:");
    expect(all).not.toContain("http:");
  });

  it("allows eval only under next dev", () => {
    expect(directives({ NODE_ENV: "development" })["script-src"]).toContain("'unsafe-eval'");
  });

  it("desktop staging env: local API and canvas listener with its per-canvas hosts", () => {
    const d = directives(DESKTOP);
    expect(d["connect-src"]).toEqual(["'self'", "http://localhost:4333"]);
    expect(d["img-src"]).toContain("http://localhost:4333");
    expect(d["media-src"]).toEqual(["'self'", "http://localhost:4333", "blob:"]);
    expect(d["frame-src"]).toEqual([
      "'self'",
      "http://localhost:4333",
      "http://localhost:4334",
      "http://*.canvas.localhost:4334",
    ]);
  });

  it("derives the canvas origin from the API port when NEXT_PUBLIC_CANVAS_URL is unset", () => {
    expect(directives({ NEXT_PUBLIC_API_URL: "http://localhost:3001" })["frame-src"]).toContain(
      "http://localhost:3002",
    );
  });

  it("desktop remote mode: adds the remote API origin (path dropped) to API directives only", () => {
    const d = directives({
      ...DESKTOP,
      ZIBBY_DESKTOP_REMOTE_API_URL: "https://mac-mini.tail1234.ts.net:4333/api/",
    });
    const remote = "https://mac-mini.tail1234.ts.net:4333";
    for (const name of ["connect-src", "img-src", "media-src", "frame-src"]) {
      expect(d[name]).toContain(remote);
    }
    expect(d["script-src"]).not.toContain(remote);
    expect(d["default-src"]).toEqual(["'self'"]);
  });

  it("ignores blank, unparsable and non-http(s) values", () => {
    const d = directives({
      NEXT_PUBLIC_API_URL: "not a url",
      NEXT_PUBLIC_REMOTE_API_URL: "  ",
      ZIBBY_DESKTOP_REMOTE_API_URL: "javascript:alert(1)",
      NEXT_PUBLIC_CANVAS_URL: "file:///etc/passwd",
      NEXT_PUBLIC_REMOTE_CANVAS_URL: "data:text/html,x",
    });
    expect(d["connect-src"]).toEqual(["'self'"]);
    expect(d["frame-src"]).toEqual(["'self'"]);
    expect(contentSecurityPolicy({ ZIBBY_DESKTOP_REMOTE_API_URL: "file:///x" })).not.toMatch(
      /\bnull\b/,
    );
  });

  it("does not repeat an origin given twice", () => {
    const d = directives({ ...DESKTOP, ZIBBY_DESKTOP_REMOTE_API_URL: "http://localhost:4333" });
    expect(d["connect-src"]).toEqual(["'self'", "http://localhost:4333"]);
  });
});

describe("cspHeaderName", () => {
  it("enforces by default", () => {
    expect(cspHeaderName({})).toBe("Content-Security-Policy");
    expect(cspHeaderName({ ZIBBY_CSP_REPORT_ONLY: "0" })).toBe("Content-Security-Policy");
  });

  it("falls back to Report-Only with ZIBBY_CSP_REPORT_ONLY=1", () => {
    expect(cspHeaderName({ ZIBBY_CSP_REPORT_ONLY: "1" })).toBe(
      "Content-Security-Policy-Report-Only",
    );
  });
});
