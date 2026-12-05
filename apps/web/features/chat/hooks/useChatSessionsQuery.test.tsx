import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useChatSessionsQuery } from "../queries/useChatSessionsQuery";

const useQuery = vi.hoisted(() => vi.fn(() => ({})));
vi.mock("../../../state/api", () => ({
  apiClient: { chat: { listSessionStates: { useQuery } } },
}));

describe("useChatSessionsQuery", () => {
  it("is never fresh, so opening the overlay refetches at once despite the global staleTime", () => {
    renderHook(() => useChatSessionsQuery(true));
    expect(useQuery).toHaveBeenCalledWith(expect.objectContaining({ staleTime: 0 }));
  });
});
