import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useDepartmentActivityQuery } from "./useDepartmentActivityQuery";

const useQuery = vi.hoisted(() => vi.fn(() => ({})));
vi.mock("../../../state/api", () => ({
  apiClient: { activity: { listActivity: { useQuery } } },
}));

describe("useDepartmentActivityQuery", () => {
  it("scopes the activity log to the department over a 14-day window", () => {
    renderHook(() => useDepartmentActivityQuery("dev"));
    expect(useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: ["departments", "dev", "activity"],
        queryData: { query: { department: "dev", days: 14, limit: 20 } },
      }),
    );
  });
});
