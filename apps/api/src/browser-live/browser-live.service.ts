import { Injectable } from "@nestjs/common";
import type { BrowserLiveEvent } from "@zibby/contracts";
import path from "node:path";
import { Observable } from "rxjs";
import {
  type CdpTarget,
  browserProfilesDir,
  pickPageTarget,
  readDevToolsPort,
  relayScreencast,
} from "./browser-live";

const POLL_MS = 1000;

async function fetchTargets(port: number): Promise<CdpTarget[] | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? ((await res.json()) as CdpTarget[]) : null;
  } catch {
    return null;
  }
}

/**
 * The live view of a headless browser an agent drives (todo 63): attaches to the CDP port that
 * browser listens on (127.0.0.1 only, found in the profile's `DevToolsActivePort`) and streams the
 * active tab's screencast. Read-only: nothing is ever sent to the page but the screencast start/acks.
 */
@Injectable()
export class BrowserLiveService {
  /** Events for one profile; the loop (and its CDP socket) ends when the subscriber leaves. */
  stream(profile: string, profilesDir = browserProfilesDir()): Observable<BrowserLiveEvent> {
    return new Observable((subscriber) => {
      const profilePath = path.join(profilesDir, profile);
      let stopped = false;
      let socket: WebSocket | null = null;
      let pageId = "";
      let state: "offline" | "live" | null = null;
      let shown = "";
      const setState = (next: "offline" | "live") => {
        if (state === next) return;
        state = next;
        subscriber.next({ type: "status", state: next });
      };
      const detach = () => {
        socket?.close();
        socket = null;
        pageId = "";
      };

      void (async () => {
        while (!stopped) {
          const port = readDevToolsPort(profilePath);
          const targets = port ? await fetchTargets(port) : null;
          if (!port || !targets) {
            detach();
            setState("offline");
          } else {
            setState("live");
            const page = pickPageTarget(targets);
            if (page && page.id !== pageId) {
              detach();
              pageId = page.id;
              const ws = new WebSocket(`ws://127.0.0.1:${port}/devtools/page/${page.id}`);
              socket = ws;
              ws.addEventListener("open", () =>
                relayScreencast(ws, (event) => subscriber.next(event)),
              );
              ws.addEventListener("error", () => {
                // The next poll re-attaches when the tab (or browser) is gone.
                if (socket === ws) detach();
              });
              ws.addEventListener("close", () => {
                if (socket === ws) detach();
              });
            }
            const info = page ? `${page.url}\n${page.title}` : "";
            if (page && info !== shown) {
              shown = info;
              subscriber.next({ type: "info", url: page.url, title: page.title });
            }
          }
          await new Promise((r) => setTimeout(r, POLL_MS));
        }
      })();

      return () => {
        stopped = true;
        detach();
      };
    });
  }
}
