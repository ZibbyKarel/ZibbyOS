import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";

/**
 * Completes a DS `HoldButton` hold the way its own tests do: the first rAF frame runs
 * synchronously, well past the hold duration, so the press confirms immediately.
 */
export function holdToConfirm(button: HTMLElement): void {
  let now = 0;
  const perf = vi.spyOn(performance, "now").mockImplementation(() => now);
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    now = 5000;
    cb(now);
    return 1;
  });
  try {
    fireEvent.pointerDown(button);
  } finally {
    raf.mockRestore();
    perf.mockRestore();
  }
}
