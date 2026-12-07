import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LOG_MODE_STORAGE_KEY, useLogMode } from "./useLogMode";

describe("useLogMode", () => {
  afterEach(() => localStorage.clear());

  it("defaults to focus", () => {
    const { result } = renderHook(() => useLogMode());
    expect(result.current[0]).toBe("focus");
  });

  it("persists a switch and applies it to every mounted hook", () => {
    const a = renderHook(() => useLogMode());
    const b = renderHook(() => useLogMode());
    act(() => a.result.current[1]("full"));
    expect(localStorage.getItem(LOG_MODE_STORAGE_KEY)).toBe("full");
    expect(b.result.current[0]).toBe("full");
  });
});
