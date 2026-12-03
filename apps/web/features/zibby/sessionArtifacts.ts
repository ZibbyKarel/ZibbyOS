import type { ChatMessage, ChatToolEvent } from "@zibby/contracts";
import type { OpenCanvas, OpenFile, OpenPage, OpenWeb } from "../chat/ChatContext";

/** One thing from the thread that opens in the overlay's side panel. */
export type SessionArtifact =
  | { key: string; kind: "canvas"; title: string; open: OpenCanvas }
  | { key: string; kind: "web"; title: string; open: OpenWeb }
  | { key: string; kind: "file"; title: string; open: OpenFile }
  | { key: string; kind: "page"; title: string; open: OpenPage }
  | { key: string; kind: "run"; title: string; id: string }
  | { key: string; kind: "approval"; title: string; id: string }
  | { key: string; kind: "browser"; title: string };

/**
 * A Playwright MCP call (`browser_navigate`, `browser_click`, …; the tool name arrives without its
 * `mcp__<server>__` prefix). The first one in a turn opens the browser panel.
 */
export function isBrowserToolEvent(e: Pick<ChatToolEvent, "name">): boolean {
  return e.name.startsWith("browser_");
}

/**
 * Everything in `messages` that opens in the side panel, in order of first appearance, once each.
 * Derived from the same tool events that render the thread's cards — nothing is stored. A later
 * mention of the same thing (e.g. a new canvas version) updates the entry in place.
 */
export function sessionArtifacts(messages: ChatMessage[]): SessionArtifact[] {
  const found = new Map<string, SessionArtifact>();
  const add = (a: SessionArtifact) => found.set(a.key, a);
  for (const message of messages) {
    for (const e of message.toolEvents ?? []) {
      if (isBrowserToolEvent(e)) add({ key: "browser", kind: "browser", title: "Browser" });
      const w = e.widget;
      if (!w) {
        if (e.runRef) add({ key: `run:${e.runRef}`, kind: "run", title: e.runRef, id: e.runRef });
        continue;
      }
      switch (w.kind) {
        case "canvas":
          add({
            key: `canvas:${w.id}`,
            kind: "canvas",
            title: w.title,
            open: { id: w.id, version: w.version, title: w.title },
          });
          break;
        case "web":
          add({
            key: `web:${w.url}`,
            kind: "web",
            title: w.title ?? new URL(w.url).host,
            open: { url: w.url, title: w.title },
          });
          break;
        case "file":
          add({
            key: `file:${w.fileId}`,
            kind: "file",
            title: w.title ?? w.path.split("/").pop() ?? w.path,
            open: { fileId: w.fileId, path: w.path, title: w.title },
          });
          break;
        case "page":
          add({
            key: `page:${w.path}`,
            kind: "page",
            title: w.title ?? w.path,
            open: { path: w.path, title: w.title },
          });
          break;
        case "run":
          add({ key: `run:${w.runRef}`, kind: "run", title: w.title ?? w.runRef, id: w.runRef });
          break;
        case "approval":
          add({
            key: `approval:${w.approvalId}`,
            kind: "approval",
            title: w.title ?? w.approvalId,
            id: w.approvalId,
          });
          break;
        default:
          break;
      }
    }
  }
  return [...found.values()];
}
