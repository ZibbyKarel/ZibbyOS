import type { ChatWidget } from "@zibby/contracts";
import type { ChatStore } from "../../chat/ChatContext";

export type WidgetOpeners = Pick<
  ChatStore,
  "openFile" | "openFolder" | "openWeb" | "openPage" | "openCanvas"
>;

/** Show a widget in the chat's side panel — the one mapping shared by card clicks and live auto-open. Returns true when it opened something. */
export function openWidget(chat: WidgetOpeners, widget: ChatWidget): boolean {
  switch (widget.kind) {
    case "file":
      chat.openFile({ fileId: widget.fileId, path: widget.path, title: widget.title });
      return true;
    case "folder":
      chat.openFolder({ path: widget.path, title: widget.title });
      return true;
    case "web":
      chat.openWeb({ url: widget.url, title: widget.title });
      return true;
    case "page":
      chat.openPage({ path: widget.path, title: widget.title });
      return true;
    case "canvas":
      chat.openCanvas({ id: widget.id, version: widget.version, title: widget.title });
      return true;
    default:
      return false;
  }
}
