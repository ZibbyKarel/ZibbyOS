import { describe, expect, it } from "vitest";
import { applyBrowserLiveEvent } from "./useBrowserLive";

describe("applyBrowserLiveEvent", () => {
  it("folds status, info and frame events", () => {
    let s = { status: "connecting" as const, url: "", title: "", frame: null as string | null };
    s = applyBrowserLiveEvent(s, { type: "status", state: "live" }) as typeof s;
    s = applyBrowserLiveEvent(s, { type: "info", url: "https://a.test/", title: "A" }) as typeof s;
    s = applyBrowserLiveEvent(s, { type: "frame", data: "AAAA", width: 1, height: 1 }) as typeof s;
    expect(s).toEqual({
      status: "live",
      url: "https://a.test/",
      title: "A",
      frame: "data:image/jpeg;base64,AAAA",
    });
  });

  it("keeps the last frame when the browser goes offline", () => {
    const s = applyBrowserLiveEvent(
      { status: "live", url: "u", title: "t", frame: "data:x" },
      { type: "status", state: "offline" },
    );
    expect(s.frame).toBe("data:x");
    expect(s.status).toBe("offline");
  });
});
