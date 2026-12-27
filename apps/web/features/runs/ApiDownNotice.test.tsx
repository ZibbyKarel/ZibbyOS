import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../i18n/messages/cs.json";
import { act, renderWithProviders, screen } from "../../test/render";

const { useApiUnreachable } = vi.hoisted(() => ({ useApiUnreachable: vi.fn() }));
vi.mock("./runEvents", () => ({ useApiUnreachable }));

import { ApiDownNotice } from "./ApiDownNotice";

const title = () => screen.queryByText(messages.apiDown.title);
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("ApiDownNotice", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows after 3 s of outage and goes when the API is back", () => {
    useApiUnreachable.mockReturnValue(true);
    const { rerender } = renderWithProviders(<ApiDownNotice />);
    expect(title()).toBeNull();
    wait(3_000);
    expect(title()).not.toBeNull();

    useApiUnreachable.mockReturnValue(false);
    rerender(<ApiDownNotice />);
    expect(title()).toBeNull();
  });

  it("never shows for an outage of 1 s", () => {
    useApiUnreachable.mockReturnValue(true);
    const { rerender } = renderWithProviders(<ApiDownNotice />);
    wait(1_000);
    useApiUnreachable.mockReturnValue(false);
    rerender(<ApiDownNotice />);
    wait(10_000);
    expect(title()).toBeNull();
  });
});
