import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUrlParam, useUrlSearch } from "../features/useUrlParam";

const replace = vi.fn();
let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => "/page",
  useSearchParams: () => new URLSearchParams(search),
}));

beforeEach(() => {
  search = "";
  replace.mockClear();
});

describe("useUrlParam", () => {
  it("reads the param, falling back to the default", () => {
    expect(renderHook(() => useUrlParam("dept", "all")).result.current[0]).toBe("all");
    search = "dept=ops";
    expect(renderHook(() => useUrlParam("dept", "all")).result.current[0]).toBe("ops");
  });

  it("replaces the URL, keeping the other params and not scrolling", () => {
    search = "q=abc";
    const { result } = renderHook(() => useUrlParam("dept", "all"));
    act(() => result.current[1]("ops"));
    expect(replace).toHaveBeenCalledWith("/page?q=abc&dept=ops", { scroll: false });
  });

  it("removes the key when set back to the default", () => {
    search = "dept=ops&q=abc";
    const { result } = renderHook(() => useUrlParam("dept", "all"));
    act(() => result.current[1]("all"));
    expect(replace).toHaveBeenCalledWith("/page?q=abc", { scroll: false });
    search = "dept=ops";
    const again = renderHook(() => useUrlParam("dept", "all"));
    act(() => again.result.current[1]("all"));
    expect(replace).toHaveBeenLastCalledWith("/page", { scroll: false });
  });
});

describe("useUrlSearch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("seeds from ?q= and writes the URL once, debounced", () => {
    search = "q=seed&tab=x";
    const { result } = renderHook(() => useUrlSearch());
    expect(result.current[0]).toBe("seed");
    act(() => result.current[1]("se"));
    act(() => result.current[1]("sea"));
    expect(replace).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith("/page?q=sea&tab=x", { scroll: false });
  });
});
