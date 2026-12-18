import { CopyableTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen } from "../../../test/render";
import { LOG_MODE_STORAGE_KEY } from "../../runs/useLogMode";
import type { ZibbyConversations } from "../conversations";
import {
  ZibbyOverlayHeaderActions,
  ZibbyOverlayHeaderTestId,
  ZibbyOverlayPresence,
} from "./ZibbyOverlayHeader";

let sessionId: string | null = null;
vi.mock("../../chat/queries/useChatTranscriptQuery", () => ({
  useChatTranscriptQuery: () => ({ data: { sessionId } }),
}));

const FULL = "3f9a1c2e-1111-2222-3333-444455556666";

function renderPresence() {
  const conversations = { activeId: "c1", activeTitle: "Chat", rename: vi.fn() };
  return renderWithProviders(
    <ZibbyOverlayPresence
      conversations={conversations as unknown as ZibbyConversations}
      onRenamingChange={vi.fn()}
      renaming={false}
      since={null}
      status="Ready"
      tone="idle"
    />,
  );
}

describe("ZibbyOverlayPresence session id", () => {
  beforeEach(() => {
    sessionId = null;
  });

  it("renders nothing without a session id", () => {
    renderPresence();
    expect(screen.queryByTestId(ZibbyOverlayHeaderTestId.SessionId)).toBeNull();
  });

  it("shows the shortened id with the full one in the title and copies the full id", async () => {
    sessionId = FULL;
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    renderPresence();
    const id = screen.getByTestId(ZibbyOverlayHeaderTestId.SessionId);
    expect(id).toHaveTextContent("3f9a1c2e…");
    expect(id).toHaveAttribute("title", FULL);
    await user.click(screen.getByTestId(CopyableTestId.Copy));
    expect(writeText).toHaveBeenCalledWith(FULL);
  });
});

describe("ZibbyOverlayHeaderActions focus toggle", () => {
  beforeEach(() => localStorage.removeItem(LOG_MODE_STORAGE_KEY));

  function renderActions() {
    const conversations = { activeId: "c1", busy: false, startNew: vi.fn() };
    return renderWithProviders(
      <ZibbyOverlayHeaderActions
        compact={false}
        conversations={conversations as unknown as ZibbyConversations}
        historyOpen={false}
        onHistoryToggle={vi.fn()}
        onRename={vi.fn()}
        threadEmpty={false}
      />,
    );
  }

  it("sits right before New chat and flips the shared log mode", () => {
    renderActions();
    const toggle = screen.getByTestId(ZibbyOverlayHeaderTestId.FocusToggle);
    const next = screen.getByTestId(ZibbyOverlayHeaderTestId.New);
    expect(toggle.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(localStorage.getItem(LOG_MODE_STORAGE_KEY)).toBe("full");
    expect(screen.getByTestId(ZibbyOverlayHeaderTestId.FocusToggle)).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});
