import { describe, expect, it, vi } from "vitest";

type OpenHandler = (details: { url: string }) => { action: string };
type NavHandler = (event: { preventDefault: () => void }, url: string) => void;

/** A stand-in window that records the handlers routeExternalLinks installs. */
class FakeWindow {
  static created: FakeWindow[] = [];
  openHandler?: OpenHandler;
  navHandler?: NavHandler;
  redirectHandler?: NavHandler;
  loadURL = vi.fn(async () => undefined);
  webContents = {
    setWindowOpenHandler: (h: OpenHandler) => {
      this.openHandler = h;
    },
    on: (event: "will-navigate" | "will-redirect", h: NavHandler) => {
      if (event === "will-redirect") this.redirectHandler = h;
      else this.navHandler = h;
    },
  };
  constructor(public options?: { webPreferences?: Record<string, unknown> }) {
    FakeWindow.created.push(this);
  }
}

vi.mock("electron", () => ({ shell: { openExternal: vi.fn() }, BrowserWindow: FakeWindow }));

const { classifyUrl, routeExternalLinks } = await import("./externalLinks");

const ORIGIN = "http://localhost:4000";
const API = "http://localhost:4333";

describe("classifyUrl", () => {
  it("keeps the app's own pages in the window", () => {
    expect(classifyUrl("http://localhost:4000/runs/abc", ORIGIN)).toBe("internal");
  });

  it("sends other web origins to the browser", () => {
    expect(classifyUrl("https://github.com/ZibbyKarel/ZibbyOS/pull/1", ORIGIN)).toBe("external");
    expect(classifyUrl("http://localhost:3000/", ORIGIN)).toBe("external");
    expect(classifyUrl("mailto:someone@example.com", ORIGIN)).toBe("external");
  });

  it("keeps API file links in the app, where the instance cookie rides along", () => {
    expect(classifyUrl("http://localhost:4333/api/chat/files/c1/a.pdf", ORIGIN, API)).toBe("api");
    // Only the API this app runs: another localhost port still goes to the browser.
    expect(classifyUrl("http://localhost:3333/api/chat/files/c1/a.pdf", ORIGIN, API)).toBe(
      "external",
    );
  });

  it("drops non-web schemes and garbage", () => {
    expect(classifyUrl("file:///etc/passwd", ORIGIN)).toBe("blocked");
    expect(classifyUrl("javascript:alert(1)", ORIGIN)).toBe("blocked");
    expect(classifyUrl("not a url", ORIGIN)).toBe("blocked");
  });
});

describe("routeExternalLinks: API windows", () => {
  const FILE = "http://localhost:4333/api/chat/files/c1/a.pdf";

  function setup() {
    FakeWindow.created = [];
    const main = new FakeWindow();
    routeExternalLinks(main as never, ORIGIN, API);
    return main;
  }

  function nav(win: FakeWindow, url: string): boolean {
    let prevented = false;
    win.navHandler?.({ preventDefault: () => (prevented = true) }, url);
    return prevented;
  }

  it("opens an API link in an explicit window: no preload, sandboxed, default session", () => {
    const main = setup();
    // Never "allow": an allowed window.open child could inherit the main window's preload.
    expect(main.openHandler?.({ url: FILE })).toEqual({ action: "deny" });
    const child = FakeWindow.created[1];
    expect(child?.loadURL).toHaveBeenCalledWith(FILE);
    const prefs = child?.options?.webPreferences ?? {};
    expect(prefs.preload).toBeUndefined();
    expect(prefs.sandbox).toBe(true);
    expect(prefs.contextIsolation).toBe(true);
    expect(prefs.nodeIntegration).toBe(false);
    expect(prefs.partition).toBeUndefined();
    expect(prefs.session).toBeUndefined();
  });

  it("opens a plain navigation to the API the same way", () => {
    const main = setup();
    expect(nav(main, FILE)).toBe(true);
    expect(FakeWindow.created[1]?.loadURL).toHaveBeenCalledWith(FILE);
  });

  it("guards the API window: no window.open, navigation only within the API origin", () => {
    const main = setup();
    main.openHandler?.({ url: FILE });
    const child = FakeWindow.created[1];
    expect(child?.openHandler?.({ url: "http://localhost:4333/x" })).toEqual({ action: "deny" });
    expect(nav(child!, "http://localhost:4333/api/runs/r1/file?path=b.png")).toBe(false);
    expect(nav(child!, "http://localhost:4000/")).toBe(true);
    expect(nav(child!, "https://evil.example/")).toBe(true);
    expect(FakeWindow.created).toHaveLength(2);
  });

  it("refuses a server redirect off the API origin, so the remote token never follows it", () => {
    const main = setup();
    main.openHandler?.({ url: FILE });
    const child = FakeWindow.created[1]!;
    const redirect = (url: string) => {
      let prevented = false;
      child.redirectHandler?.({ preventDefault: () => (prevented = true) }, url);
      return prevented;
    };
    expect(redirect("http://localhost:4333/api/chat/files/c1/b.pdf")).toBe(false);
    expect(redirect("https://evil.example/landing")).toBe(true);
    expect(redirect("http://localhost:4334/")).toBe(true);
  });
});
