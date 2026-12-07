import { CopyableTestId } from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "../../../test/render";
import type { ZibbyConversations } from "../conversations";
import { ZibbyOverlayHeaderTestId, ZibbyOverlayPresence } from "./ZibbyOverlayHeader";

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
