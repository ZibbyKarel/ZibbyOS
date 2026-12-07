import { renderSettings as render, screen } from "../testing/renderSettings";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InstanceAccessSection, InstanceAccessSectionTestId } from "./InstanceAccessSection";

const refetch = vi.fn();
const removeQueries = vi.fn();
vi.mock("../../instance-auth", () => ({
  useInstanceTokenQuery: () => ({ refetch }),
  getInstanceTokenQueryKey: () => ["instance-token"],
}));
vi.mock("@tanstack/react-query", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ removeQueries }),
}));

beforeEach(() => {
  refetch.mockReset();
  removeQueries.mockReset();
});

async function openPanel() {
  const header = screen.queryByRole("button", { expanded: false });
  if (header) await userEvent.click(header);
}

describe("InstanceAccessSection", () => {
  it("copies the fetched token, confirms, and drops it from the cache", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    refetch.mockResolvedValue({ data: { token: "abc" } });
    render(<InstanceAccessSection />);
    await openPanel();
    expect(screen.queryByTestId(InstanceAccessSectionTestId.Copied)).toBeNull();
    await user.click(screen.getByTestId(InstanceAccessSectionTestId.Copy));
    expect(writeText).toHaveBeenCalledWith("abc");
    expect(await screen.findByTestId(InstanceAccessSectionTestId.Copied)).toBeInTheDocument();
    expect(removeQueries).toHaveBeenCalledWith({ queryKey: ["instance-token"] });
    expect(screen.queryByTestId(InstanceAccessSectionTestId.Failed)).toBeNull();
  });

  it("shows a failure when the token can't be read (401/503 → no data)", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    refetch.mockResolvedValue({ data: undefined });
    render(<InstanceAccessSection />);
    await openPanel();
    await user.click(screen.getByTestId(InstanceAccessSectionTestId.Copy));
    expect(await screen.findByTestId(InstanceAccessSectionTestId.Failed)).toBeInTheDocument();
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByTestId(InstanceAccessSectionTestId.Copied)).toBeNull();
  });

  it("shows a failure when the clipboard write rejects, and still drops the token", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    refetch.mockResolvedValue({ data: { token: "abc" } });
    render(<InstanceAccessSection />);
    await openPanel();
    await user.click(screen.getByTestId(InstanceAccessSectionTestId.Copy));
    expect(await screen.findByTestId(InstanceAccessSectionTestId.Failed)).toBeInTheDocument();
    expect(removeQueries).toHaveBeenCalledWith({ queryKey: ["instance-token"] });
  });
});
