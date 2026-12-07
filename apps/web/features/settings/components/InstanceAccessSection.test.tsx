import { renderSettings as render, screen } from "../testing/renderSettings";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { InstanceAccessSection, InstanceAccessSectionTestId } from "./InstanceAccessSection";

const refetch = vi.fn();
vi.mock("../../instance-auth", () => ({ useInstanceTokenQuery: () => ({ refetch }) }));

async function openPanel() {
  const header = screen.queryByRole("button", { expanded: false });
  if (header) await userEvent.click(header);
}

describe("InstanceAccessSection", () => {
  it("copies the fetched token to the clipboard and confirms", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    refetch.mockResolvedValue({ data: { token: "abc" } });
    render(<InstanceAccessSection />);
    await openPanel();
    expect(screen.queryByTestId(InstanceAccessSectionTestId.Copied)).toBeNull();
    await user.click(screen.getByTestId(InstanceAccessSectionTestId.Copy));
    expect(writeText).toHaveBeenCalledWith("abc");
    expect(await screen.findByTestId(InstanceAccessSectionTestId.Copied)).toBeInTheDocument();
  });
});
