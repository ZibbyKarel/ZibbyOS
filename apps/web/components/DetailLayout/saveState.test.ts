import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { isDirty, useDetailSaveState } from "./saveState";

describe("isDirty", () => {
  it("compares deeply and treats an undefined property as absent", () => {
    expect(isDirty({ a: [1, { b: "x" }], c: undefined }, { a: [1, { b: "x" }] })).toBe(false);
    expect(isDirty({ a: [1, { b: "x" }] }, { a: [1, { b: "y" }] })).toBe(true);
    expect(isDirty({ a: [1] }, { a: [1, 2] })).toBe(true);
    expect(isDirty({ a: null }, { a: {} })).toBe(true);
    expect(isDirty([], {})).toBe(true);
    expect(isDirty("a", "a")).toBe(false);
  });
});

describe("useDetailSaveState", () => {
  it("is silent when pristine, unsaved after an edit, saving while pending, saved after success", () => {
    const { result, rerender } = renderHook(
      ({ value, pending }: { value: { name: string }; pending: boolean }) =>
        useDetailSaveState(value, pending),
      { initialProps: { value: { name: "a" }, pending: false } },
    );
    expect(result.current.saveState).toBeUndefined();
    rerender({ value: { name: "b" }, pending: false });
    expect(result.current.saveState).toBe("unsaved");
    rerender({ value: { name: "b" }, pending: true });
    expect(result.current.saveState).toBe("saving");
    act(() => result.current.markSaved({ name: "b" }));
    rerender({ value: { name: "b" }, pending: false });
    expect(result.current.saveState).toBe("saved");
    rerender({ value: { name: "c" }, pending: false });
    expect(result.current.saveState).toBe("unsaved");
  });
});
