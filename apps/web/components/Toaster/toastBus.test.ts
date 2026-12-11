import { MutationCache, MutationObserver, QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { isInlineErrorMutation, mutationRetry, toastBus } from "./toastBus";

describe("toastBus (43)", () => {
  it("delivers emits to a subscriber (with an id)", () => {
    const fn = vi.fn();
    const unsub = toastBus.subscribe(fn);
    toastBus.emit();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn.mock.calls[0]?.[0]).toHaveProperty("id");
    unsub();
  });

  it("stops delivering after unsubscribe", () => {
    const fn = vi.fn();
    toastBus.subscribe(fn)();
    toastBus.emit();
    expect(fn).not.toHaveBeenCalled();
  });

  it("carries a custom message when provided", () => {
    const fn = vi.fn();
    const unsub = toastBus.subscribe(fn);
    toastBus.emit({ message: "boom" });
    expect(fn.mock.calls[0]?.[0].message).toBe("boom");
    unsub();
  });
});

describe("isInlineErrorMutation (W1 — no double toast)", () => {
  it("is true only for meta.inlineError === true", () => {
    expect(isInlineErrorMutation({ options: { meta: { inlineError: true } } })).toBe(true);
    expect(isInlineErrorMutation({ options: { meta: { inlineError: "yes" } } })).toBe(false);
    expect(isInlineErrorMutation({ options: {} })).toBe(false);
    expect(isInlineErrorMutation(undefined)).toBe(false);
  });
});

describe("mutationRetry (Retry is opt-in)", () => {
  const mutation = (meta?: Record<string, unknown>) => ({
    options: { meta },
    execute: vi.fn(() => Promise.reject(new Error("again"))),
  });

  it("offers no Retry without meta.retryable === true", () => {
    expect(mutationRetry(new Error("x"), 1, mutation())).toBeUndefined();
    expect(mutationRetry(new Error("x"), 1, mutation({ retryable: "yes" }))).toBeUndefined();
    expect(mutationRetry(new Error("x"), 1, undefined)).toBeUndefined();
  });

  it("offers no Retry for an operator-token 401", () => {
    expect(
      mutationRetry({ status: 401, body: {} }, 1, mutation({ retryable: true })),
    ).toBeUndefined();
  });

  it("re-runs the same mutation with the same variables and swallows a second failure", async () => {
    const m = mutation({ retryable: true });
    const retry = mutationRetry(new Error("x"), { id: "a" }, m);
    expect(retry).toBeTypeOf("function");
    retry?.();
    expect(m.execute).toHaveBeenCalledWith({ id: "a" });
    await Promise.resolve();
  });

  it("re-runs a failed mutation on a real QueryClient with the same variables", async () => {
    let retry: (() => void) | undefined;
    const mutationFn = vi
      .fn<(v: { id: string }) => Promise<string>>()
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValueOnce("ok");
    const client = new QueryClient({
      mutationCache: new MutationCache({
        onError: (error, variables, _context, mutation) => {
          retry = mutationRetry(error, variables, mutation);
        },
      }),
    });
    const observer = new MutationObserver(client, { mutationFn, meta: { retryable: true } });
    await observer.mutate({ id: "a" }).catch(() => undefined);
    expect(retry).toBeTypeOf("function");
    retry?.();
    await vi.waitFor(() => expect(mutationFn).toHaveBeenCalledTimes(2));
    expect(mutationFn.mock.calls[1]?.[0]).toEqual({ id: "a" });
  });
});
