import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BrowserLiveEvent } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import {
  type CdpSocket,
  chatBrowserMcpServer,
  liveBrowserArgs,
  pickPageTarget,
  readDevToolsPort,
  relayScreencast,
} from "./browser-live";

describe("liveBrowserArgs", () => {
  it("is headless, on the profile dir, with a CDP-port config", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bl-"));
    const args = liveBrowserArgs(dir, "kdp");
    // pinned to the same `chrome` channel Connect opens
    expect(args.slice(0, 4)).toEqual(["--browser", "chrome", "--headless", "--user-data-dir"]);
    expect(args[4]).toBe(path.join(dir, "kdp"));
    const config = JSON.parse(readFileSync(args[6] as string, "utf8"));
    expect(config.browser.launchOptions.args).toEqual(["--remote-debugging-port=0"]);
  });

  it("the chat's browser server is a headless stdio playwright-mcp", () => {
    const server = chatBrowserMcpServer(mkdtempSync(path.join(tmpdir(), "bl-")));
    expect(server["type"]).toBe("stdio");
    expect(server["args"]).toContain("--headless");
  });
});

describe("readDevToolsPort", () => {
  it("reads the first line, rejects junk and missing files", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bl-"));
    expect(readDevToolsPort(dir)).toBeNull();
    writeFileSync(path.join(dir, "DevToolsActivePort"), "63345\n/devtools/browser/x");
    expect(readDevToolsPort(dir)).toBe(63345);
    writeFileSync(path.join(dir, "DevToolsActivePort"), "80\n/x");
    expect(readDevToolsPort(dir)).toBeNull();
    mkdirSync(path.join(dir, "sub"));
    expect(readDevToolsPort(path.join(dir, "sub"))).toBeNull();
  });
});

describe("pickPageTarget", () => {
  it("takes the first page, never browser UI", () => {
    const t = (id: string, type: string) => ({ id, type, url: "u", title: "t" });
    expect(pickPageTarget([t("A1", "browser_ui"), t("B2", "page"), t("C3", "page")])?.id).toBe(
      "B2",
    );
    expect(pickPageTarget([t("A1", "browser_ui")])).toBeNull();
    expect(pickPageTarget([t("../x", "page")])).toBeNull();
  });
});

describe("relayScreencast", () => {
  it("starts the screencast, emits each frame and acks it", () => {
    const sent: string[] = [];
    let onMessage: (e: { data: unknown }) => void = () => {};
    const ws: CdpSocket = {
      send: (d) => sent.push(d),
      addEventListener: (_t, cb) => {
        onMessage = cb;
      },
    };
    const events: BrowserLiveEvent[] = [];
    relayScreencast(ws, (e) => events.push(e));
    expect(JSON.parse(sent[0] as string).method).toBe("Page.startScreencast");

    onMessage({
      data: JSON.stringify({
        method: "Page.screencastFrame",
        params: { data: "AAAA", sessionId: 7, metadata: { deviceWidth: 800, deviceHeight: 600 } },
      }),
    });
    onMessage({ data: "not json" });
    onMessage({ data: JSON.stringify({ method: "Other.event", params: {} }) });

    expect(events).toEqual([{ type: "frame", data: "AAAA", width: 800, height: 600 }]);
    expect(JSON.parse(sent[1] as string)).toMatchObject({
      method: "Page.screencastFrameAck",
      params: { sessionId: 7 },
    });
    expect(sent).toHaveLength(2);
  });
});
