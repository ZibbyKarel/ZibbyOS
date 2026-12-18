import "@testing-library/jest-dom/vitest";

// jsdom ships no ResizeObserver; some richer components (e.g. the Markdown
// editor's autosizing internals) reference it on mount.
if (!("ResizeObserver" in globalThis)) {
  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ResizeObserver as unknown as typeof globalThis.ResizeObserver;
}

// Node >= 25 ships a global `localStorage` getter that is undefined without
// --localstorage-file and shadows jsdom's Storage; install an in-memory one.
if (typeof window !== "undefined" && !window.localStorage) {
  const data = new Map<string, string>();
  const storage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k: string) => data.get(k) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => void data.delete(k),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
  } satisfies Storage;
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
}
