import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useIsEmbedded } from "./useIsEmbedded";

const originalTop = Object.getOwnPropertyDescriptor(window, "top");

describe("useIsEmbedded", () => {
  afterEach(() => {
    if (originalTop) Object.defineProperty(window, "top", originalTop);
  });

  it("is false in a top-level window", () => {
    const { result } = renderHook(() => useIsEmbedded());
    expect(result.current).toBe(false);
  });

  it("is true inside a frame (window.top is another window)", () => {
    Object.defineProperty(window, "top", { value: {}, configurable: true });
    const { result } = renderHook(() => useIsEmbedded());
    expect(result.current).toBe(true);
  });

  it("is true when reading window.top throws (cross-origin parent)", () => {
    Object.defineProperty(window, "top", {
      get: () => {
        throw new Error("SecurityError");
      },
      configurable: true,
    });
    const { result } = renderHook(() => useIsEmbedded());
    expect(result.current).toBe(true);
  });
});
