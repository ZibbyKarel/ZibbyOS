import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { HealthStrip, ServiceRow, ServiceRowTestId } from "./ServiceRow";

describe("ServiceRow", () => {
  it("renders name, status and action; opens through the main area", async () => {
    const onClick = vi.fn();
    render(
      <ServiceRow
        action={<button type="button">Sign in</button>}
        logo="GH"
        name="GitHub"
        onClick={onClick}
        rowKey="w:gh"
        status="Connected"
      />,
    );
    expect(screen.getByTestId(ServiceRowTestId.Name)).toHaveTextContent("GitHub");
    expect(screen.getByTestId(ServiceRowTestId.Status)).toHaveTextContent("Connected");
    expect(screen.getByTestId(ServiceRowTestId.Root)).toHaveAttribute("data-rk", "w:gh");
    expect(screen.getByTestId(ServiceRowTestId.Action)).toHaveTextContent("Sign in");
    await userEvent.click(screen.getByTestId(ServiceRowTestId.Open));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("is static without onClick and flags attention", () => {
    render(<ServiceRow attention logo="X" name="X" />);
    expect(screen.queryByTestId(ServiceRowTestId.Open)).toBeNull();
    expect(screen.getByTestId(ServiceRowTestId.Root)).toHaveAttribute("data-attention", "true");
  });
});

describe("HealthStrip", () => {
  it("is an image with a text alternative and one segment per item", () => {
    render(<HealthStrip label="1 connected, 1 disconnected" segments={[true, false]} />);
    const strip = screen.getByTestId(ServiceRowTestId.Health);
    expect(strip).toHaveRole("img");
    expect(strip).toHaveAccessibleName("1 connected, 1 disconnected");
    const segs = screen.getAllByTestId(ServiceRowTestId.HealthSegment);
    expect(segs.map((s) => s.getAttribute("data-ok"))).toEqual(["true", "false"]);
  });
});
