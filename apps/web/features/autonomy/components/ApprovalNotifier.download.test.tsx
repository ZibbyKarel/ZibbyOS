import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as render } from "../../../test/render";
import { ApprovalNotifier } from "./ApprovalNotifier";

const bus = vi.hoisted(() => ({ emit: (_: unknown) => {} }));
vi.mock("../../runs/runEvents", () => ({
  onRunEvent: (listener: (event: unknown) => void) => {
    bus.emit = listener;
    return () => undefined;
  },
}));

afterEach(() => vi.unstubAllGlobals());

describe("ApprovalNotifier: downloads", () => {
  it("does not show the server's English summary", () => {
    const shown = vi.fn();
    vi.stubGlobal(
      "Notification",
      class {
        static permission = "granted";
        constructor(title: string, options: { body?: string }) {
          shown(title, options.body);
        }
      },
    );
    render(<ApprovalNotifier />);
    bus.emit({
      scope: "activity",
      kind: "approval-requested",
      entry: {
        summary: "approval needed: downloads wants to downloads.start",
        refs: { status: "download-batch" },
      },
    });
    expect(shown.mock.calls[0]?.[1]).toBe("Navržené stahování čeká na tvé schválení.");
  });
});
