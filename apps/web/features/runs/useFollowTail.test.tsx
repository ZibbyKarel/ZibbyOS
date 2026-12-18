import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useFollowTail } from "./useFollowTail";

function fakeEl() {
  const el = document.createElement("div");
  Object.defineProperty(el, "scrollHeight", { value: 1000, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
  el.scrollTop = 600;
  return el;
}
const scrollTo = (el: HTMLElement, top: number) => {
  el.scrollTop = top;
  act(() => {
    el.dispatchEvent(new Event("scroll"));
  });
};

describe("useFollowTail", () => {
  it("pins to the bottom on first enable and when content changes while at bottom", () => {
    const el = fakeEl();
    el.scrollTop = 0;
    const { rerender } = renderHook(({ k }) => useFollowTail(el, k, true), {
      initialProps: { k: 1 },
    });
    expect(el.scrollTop).toBe(1000);
    el.scrollTop = 590; // within the 24px threshold
    scrollTo(el, 590);
    rerender({ k: 2 });
    expect(el.scrollTop).toBe(1000);
  });

  it("leaves a user who scrolled up alone; scrollToBottom resumes following", () => {
    const el = fakeEl();
    const { result, rerender } = renderHook(({ k }) => useFollowTail(el, k, true), {
      initialProps: { k: 1 },
    });
    scrollTo(el, 400); // 200px below
    expect(result.current.atBottom).toBe(false);
    rerender({ k: 2 });
    expect(el.scrollTop).toBe(400);
    act(() => result.current.scrollToBottom());
    expect(el.scrollTop).toBe(1000);
    expect(result.current.atBottom).toBe(true);
    el.scrollTop = 0;
    rerender({ k: 3 });
    expect(el.scrollTop).toBe(1000);
  });

  it("re-pins when the content key changes with the mode, and clears the arrow on re-enable", () => {
    const el = fakeEl();
    const { result, rerender } = renderHook(({ k, on }) => useFollowTail(el, k, on), {
      initialProps: { k: "full:1", on: true },
    });
    el.scrollTop = 0;
    rerender({ k: "focus:1", on: true });
    expect(el.scrollTop).toBe(1000);
    scrollTo(el, 100);
    rerender({ k: "focus:1", on: false });
    rerender({ k: "focus:1", on: true });
    expect(result.current.atBottom).toBe(true);
    expect(el.scrollTop).toBe(1000);
  });
});
