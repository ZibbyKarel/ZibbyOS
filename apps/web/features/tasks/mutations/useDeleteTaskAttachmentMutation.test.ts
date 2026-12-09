import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../state/api", () => ({ API_URL: "http://api.test" }));

import { useDeleteTaskAttachmentMutation } from "./useDeleteTaskAttachmentMutation";

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: qc }, children);
  };
}

describe("useDeleteTaskAttachmentMutation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("DELETEs one file of a set and returns the remaining files", async () => {
    const body = { attachmentSetId: "set_1", files: [{ name: "a.txt", size: 2 }] };
    vi.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify(body), { status: 200 }),
    );
    const { result } = renderHook(() => useDeleteTaskAttachmentMutation(), {
      wrapper: makeWrapper(),
    });

    let resolved: unknown;
    await act(async () => {
      resolved = await result.current.mutateAsync({ attachmentSetId: "set_1", name: "b (2).txt" });
    });

    expect(resolved).toEqual(body);
    expect(global.fetch).toHaveBeenCalledWith(
      "http://api.test/api/tasks/attachments/set_1/b%20(2).txt",
      expect.objectContaining({ method: "DELETE", credentials: "include" }),
    );
  });

  it("throws when the response is not ok", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(new Response("gone", { status: 409 }));
    const { result } = renderHook(() => useDeleteTaskAttachmentMutation(), {
      wrapper: makeWrapper(),
    });
    await act(async () => {
      await expect(
        result.current.mutateAsync({ attachmentSetId: "set_1", name: "a.txt" }),
      ).rejects.toThrow("Remove failed (409)");
    });
  });
});
