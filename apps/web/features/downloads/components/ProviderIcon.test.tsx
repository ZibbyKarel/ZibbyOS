import { describe, expect, it } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { ProviderIconTestId as Id, ProviderIcon } from "./ProviderIcon";

describe("ProviderIcon", () => {
  it("shows the bundled static icon of a known provider, decoratively", () => {
    render(<ProviderIcon providerId="webshare" />);
    const img = screen.getByRole("presentation", { hidden: true });
    expect(img).toHaveAttribute("src", "/providers/webshare.png");
    expect(img).toHaveAttribute("alt", "");
  });

  it("serves fastshare from its own bundled file", () => {
    render(<ProviderIcon providerId="fastshare" />);
    expect(screen.getByRole("presentation", { hidden: true })).toHaveAttribute(
      "src",
      "/providers/fastshare.png",
    );
  });

  it.each(["sdilej", "prehrajto", "hellspy"])("serves %s from its own bundled file", (id) => {
    render(<ProviderIcon providerId={id} />);
    expect(screen.getByRole("presentation", { hidden: true })).toHaveAttribute(
      "src",
      `/providers/${id}.png`,
    );
  });

  it("shows a direct link as the neutral glyph", () => {
    const { container } = render(<ProviderIcon providerId="direct" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("falls back to a neutral glyph for a provider without an icon, requesting nothing", () => {
    const { container } = render(<ProviderIcon providerId="newhost" />);
    expect(screen.getByTestId(Id.Root)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("never builds an icon path from a hostile provider id", () => {
    const { container } = render(<ProviderIcon providerId="../../etc/x" />);
    expect(container.querySelector("img")).toBeNull();
  });
});
