import { act, fireEvent, renderWithProviders as render, screen } from "../../test/render";
import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "./Toaster";
import { emitMutationError } from "./toastBus";
import { UNDO_DELETE_MS, undoPendingDelete, useUndoableDelete } from "./undoableDelete";
import cs from "../../i18n/messages/cs.json";

type List = { status: number; body: { id: string }[] };
const KEY = ["things"] as const;

function setup(commit: (id: string) => Promise<unknown> = () => Promise.resolve({ status: 204 })) {
  // The app's wiring (providers.tsx): every failed mutation toasts through the bus.
  const qc = new QueryClient({
    mutationCache: new MutationCache({ onError: (e) => emitMutationError(e) }),
  });
  qc.setQueryData<List>(KEY, { status: 200, body: [{ id: "a" }, { id: "b" }] });
  const del = vi.fn(commit);
  const api: { remove?: (id: string) => void } = {};

  function Harness() {
    const removeWithUndo = useUndoableDelete();
    const mutation = useMutation({ mutationFn: del });
    api.remove = (id) =>
      removeWithUndo({
        id,
        listKey: KEY,
        message: `Deleted ${id}`,
        commit: () => mutation.mutateAsync(id),
      });
    return <input aria-label="field" />;
  }

  const view = render(
    <QueryClientProvider client={qc}>
      <Harness />
      <Toaster />
    </QueryClientProvider>,
  );
  const rows = () => qc.getQueryData<List>(KEY)?.body.map((r) => r.id);
  const remove = (id: string) => act(() => api.remove?.(id));
  return { qc, del, rows, remove, view };
}

const settle = () => act(async () => {});

afterEach(() => {
  act(() => undoPendingDelete());
  vi.useRealTimers();
});

describe("useUndoableDelete — light delete with a deferred commit", () => {
  it("hides the row at once and shows the undo pill; Undo sends nothing and restores", async () => {
    const { del, rows, remove } = setup();
    remove("a");
    expect(rows()).toEqual(["b"]);
    expect(screen.getByRole("status")).toHaveTextContent("Deleted a");
    fireEvent.click(screen.getByRole("button", { name: cs.common.undo }));
    await settle();
    expect(del).not.toHaveBeenCalled();
    expect(rows()).toEqual(["a", "b"]);
    expect(screen.queryByText("Deleted a")).not.toBeInTheDocument();
  });

  it("keeps the row hidden when the list refetches inside the undo window", () => {
    const { qc, rows, remove } = setup();
    remove("a");
    act(() => qc.setQueryData<List>(KEY, { status: 200, body: [{ id: "a" }, { id: "b" }] }));
    expect(rows()).toEqual(["b"]);
  });

  it("sends exactly one DELETE when the toast expires", async () => {
    vi.useFakeTimers();
    const { del, rows, remove } = setup();
    remove("a");
    act(() => vi.advanceTimersByTime(UNDO_DELETE_MS - 1));
    await settle();
    expect(del).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    await settle();
    expect(del).toHaveBeenCalledTimes(1);
    expect(del.mock.calls[0]?.[0]).toBe("a");
    expect(rows()).toEqual(["b"]);
    expect(screen.queryByText("Deleted a")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(UNDO_DELETE_MS * 2));
    await settle();
    expect(del).toHaveBeenCalledTimes(1);
  });

  it("pauses the timer while hovered", async () => {
    vi.useFakeTimers();
    const { del, remove } = setup();
    remove("a");
    fireEvent.mouseEnter(screen.getByRole("status"));
    act(() => vi.advanceTimersByTime(UNDO_DELETE_MS * 2));
    await settle();
    expect(del).not.toHaveBeenCalled();
    fireEvent.mouseLeave(screen.getByRole("status"));
    act(() => vi.advanceTimersByTime(UNDO_DELETE_MS));
    await settle();
    expect(del).toHaveBeenCalledTimes(1);
  });

  it("flushes at once on pagehide", async () => {
    const { del, remove } = setup();
    remove("a");
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await settle();
    expect(del).toHaveBeenCalledTimes(1);
  });

  it("flushes at once when the Toaster unmounts", async () => {
    const { del, remove, view } = setup();
    remove("a");
    view.unmount();
    await settle();
    expect(del).toHaveBeenCalledTimes(1);
  });

  it("a second undoable delete flushes the first", async () => {
    const { del, rows, remove } = setup();
    remove("a");
    remove("b");
    await settle();
    expect(del).toHaveBeenCalledTimes(1);
    expect(del.mock.calls[0]?.[0]).toBe("a");
    expect(rows()).toEqual([]);
    expect(screen.getByRole("status")).toHaveTextContent("Deleted b");
  });

  it("a failed commit brings the row back and shows the error toast", async () => {
    const { rows, remove } = setup(() => Promise.reject({ status: 500, body: {} }));
    remove("a");
    fireEvent.click(screen.getByRole("button", { name: cs.common.close }));
    await settle();
    expect(rows()).toEqual(["a", "b"]);
    expect(screen.getByRole("alert")).toHaveTextContent(cs.common.mutationError);
  });

  it("a 401 commit brings the row back and shows the operator-token notice", async () => {
    const { rows, remove } = setup(() =>
      Promise.reject({
        status: 401,
        body: { message: "This operator action requires the operator token." },
      }),
    );
    remove("a");
    fireEvent.click(screen.getByRole("button", { name: cs.common.close }));
    await settle();
    expect(rows()).toEqual(["a", "b"]);
    expect(screen.getByRole("alert")).toHaveTextContent(cs.approvals.operatorTokenMissing);
  });

  it("⌘Z / Ctrl+Z undoes, but not while typing in a field", async () => {
    const { del, rows, remove } = setup();
    remove("a");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "field" }), { key: "z", metaKey: true });
    expect(rows()).toEqual(["b"]);
    expect(screen.getByRole("status")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await settle();
    expect(rows()).toEqual(["a", "b"]);
    expect(del).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
