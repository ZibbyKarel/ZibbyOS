import { fireEvent, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSectionHotkeys } from "./useSectionHotkeys";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const HREFS = ["/a", "/b", "/c"];

describe("useSectionHotkeys", () => {
  beforeEach(() => push.mockClear());

  it("navigates to the Nth section on Alt+Digit (matched by code)", () => {
    renderHook(() => useSectionHotkeys(HREFS));
    fireEvent.keyDown(window, { code: "Digit2", key: "™", altKey: true });
    expect(push).toHaveBeenCalledWith("/b");
  });

  it("ignores out-of-range digits, other modifiers, disabled and typing", () => {
    const { unmount } = renderHook(() => useSectionHotkeys(HREFS));
    fireEvent.keyDown(window, { code: "Digit9", altKey: true });
    fireEvent.keyDown(window, { code: "Digit1" });
    fireEvent.keyDown(window, { code: "Digit1", altKey: true, metaKey: true });
    const input = document.body.appendChild(document.createElement("input"));
    fireEvent.keyDown(input, { code: "Digit1", altKey: true });
    expect(push).not.toHaveBeenCalled();
    unmount();
    renderHook(() => useSectionHotkeys(HREFS, false));
    fireEvent.keyDown(window, { code: "Digit1", altKey: true });
    expect(push).not.toHaveBeenCalled();
  });
});
