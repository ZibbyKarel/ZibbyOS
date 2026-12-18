import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import en from "../../i18n/messages/en.json";
import { RouteProgress, shouldStartFor } from "./RouteProgress";

const nav = vi.hoisted(() => ({ pathname: "/chat" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(),
}));

const current = new URL("http://localhost/chat?a=1");
const click = (init: MouseEventInit = {}) => new MouseEvent("click", { button: 0, ...init });
function link(href: string, attrs: Record<string, string> = {}) {
  const a = document.createElement("a");
  a.setAttribute("href", href);
  Object.entries(attrs).forEach(([k, v]) => a.setAttribute(k, v));
  return a;
}

describe("shouldStartFor", () => {
  it("starts for a same-origin different path", () => {
    expect(shouldStartFor(click(), link("http://localhost/runs"), current)).toBe(true);
  });
  it("ignores same path+search and hash-only changes", () => {
    expect(shouldStartFor(click(), link("/chat?a=1"), current)).toBe(false);
    expect(shouldStartFor(click(), link("/chat?a=1#x"), current)).toBe(false);
  });
  it("ignores modifier keys and non-primary buttons", () => {
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
      expect(shouldStartFor(click(init), link("/runs"), current)).toBe(false);
    }
  });
  it("ignores _blank, download and other origins", () => {
    expect(shouldStartFor(click(), link("/runs", { target: "_blank" }), current)).toBe(false);
    expect(shouldStartFor(click(), link("/runs", { download: "" }), current)).toBe(false);
    expect(shouldStartFor(click(), link("https://example.com/runs"), current)).toBe(false);
  });
});

describe("RouteProgress", () => {
  const ui = () => (
    <NextIntlClientProvider locale="en" messages={en}>
      <RouteProgress />
    </NextIntlClientProvider>
  );
  let anchor: HTMLAnchorElement;
  beforeEach(() => {
    vi.useFakeTimers();
    nav.pathname = "/chat";
    anchor = link("/runs");
    document.body.append(anchor);
  });
  afterEach(() => {
    anchor.remove();
    vi.useRealTimers();
  });

  it("shows after the delay and hides on route change", () => {
    const { rerender } = render(ui());
    act(() => anchor.click());
    expect(screen.queryByRole("progressbar")).toBeNull();
    act(() => vi.advanceTimersByTime(120));
    expect(screen.getByRole("progressbar", { name: "Loading page" })).toBeInTheDocument();
    nav.pathname = "/runs";
    rerender(ui());
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("hides after the 10 s safety timeout", () => {
    render(ui());
    act(() => anchor.click());
    act(() => vi.advanceTimersByTime(120));
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("starts on popstate to a different path and stops on the pathname change", () => {
    const { rerender } = render(ui());
    act(() => {
      window.history.pushState({}, "", "/runs");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    act(() => vi.advanceTimersByTime(120));
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    nav.pathname = "/runs";
    rerender(ui());
    expect(screen.queryByRole("progressbar")).toBeNull();
    window.history.pushState({}, "", "/");
  });

  it("does not start for a click on a link to the current URL", () => {
    window.history.pushState({}, "", "/chat");
    render(ui());
    const same = link("/chat");
    document.body.append(same);
    act(() => same.click());
    act(() => vi.advanceTimersByTime(120));
    expect(screen.queryByRole("progressbar")).toBeNull();
    same.remove();
    window.history.pushState({}, "", "/");
  });
});
