import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { getDepartmentUsageQueryKey, useDepartmentUsageQuery } from "./useDepartmentUsageQuery";

const useQuery = vi.hoisted(() => vi.fn(() => ({})));
vi.mock("../../../state/api", () => ({
  apiClient: { registries: { getDepartmentUsage: { useQuery } } },
}));

describe("useDepartmentUsageQuery", () => {
  it("reads the department's usage under its own key", () => {
    renderHook(() => useDepartmentUsageQuery("dev"));
    expect(useQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: ["departments", "dev", "usage"],
        queryData: { params: { id: "dev" } },
      }),
    );
    expect(getDepartmentUsageQueryKey("ops")).toEqual(["departments", "ops", "usage"]);
  });
});
