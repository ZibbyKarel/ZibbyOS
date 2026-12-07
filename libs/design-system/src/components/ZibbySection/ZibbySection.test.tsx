import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import {
  ZibbySection,
  ZibbySectionCompanyButton,
  ZibbySectionOrbButton,
  ZibbySectionStatusButton,
  ZibbySectionTestId,
} from "./ZibbySection";

describe("ZibbySection", () => {
  it("is a labelled group with two buttons tinted by the status", async () => {
    const user = userEvent.setup();
    const onOrb = vi.fn();
    const onStatus = vi.fn();
    render(
      <ZibbySection ariaLabel="Zibby" status="paused">
        <ZibbySectionOrbButton aria-label="Ask Zibby" onClick={onOrb} orb={<i>o</i>}>
          Zibby
        </ZibbySectionOrbButton>
        <ZibbySectionStatusButton aria-label="Status" label="Paused" onClick={onStatus} />
      </ZibbySection>,
    );
    const root = screen.getByTestId(ZibbySectionTestId.Root);
    expect(root).toHaveRole("group");
    expect(root).toHaveAccessibleName("Zibby");
    expect(root).toHaveAttribute("data-status", "paused");
    expect(screen.getByTestId(ZibbySectionTestId.OrbSlot)).toHaveTextContent("o");
    await user.click(screen.getByTestId(ZibbySectionTestId.OrbButton));
    await user.click(screen.getByTestId(ZibbySectionTestId.StatusButton));
    expect(onOrb).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton)).toHaveTextContent("Paused");
  });

  it("is more prominent with autonomy: halo in Poloautomat, breathing glow in Automat, calm otherwise", () => {
    const { rerender } = render(
      <ZibbySection ariaLabel="Zibby" status="paused">
        <ZibbySectionStatusButton aria-label="Status" label="x" />
      </ZibbySection>,
    );
    const root = () => screen.getByTestId(ZibbySectionTestId.Root);
    expect(root().className).not.toMatch(/animate-zb-glow|shadow-/);
    rerender(
      <ZibbySection ariaLabel="Zibby" status="run">
        <ZibbySectionStatusButton aria-label="Status" label="x" />
      </ZibbySection>,
    );
    expect(root().className).toContain("shadow-");
    expect(root().className).not.toContain("animate-zb-glow");
    rerender(
      <ZibbySection ariaLabel="Zibby" status="auto">
        <ZibbySectionStatusButton aria-label="Status" label="x" />
      </ZibbySection>,
    );
    expect(root().className).toContain("animate-zb-glow");
  });

  it("tints the full-Automat status amber", () => {
    render(
      <ZibbySection ariaLabel="Zibby" status="auto">
        <ZibbySectionStatusButton aria-label="Status" label="Auto" />
      </ZibbySection>,
    );
    const root = screen.getByTestId(ZibbySectionTestId.Root);
    expect(root).toHaveAttribute("data-status", "auto");
    expect(root).toHaveClass("border-accent");
  });

  it("the status button has no chevron", () => {
    render(
      <ZibbySection ariaLabel="Zibby" status="run">
        <ZibbySectionStatusButton aria-label="Status" label="Running" />
      </ZibbySection>,
    );
    expect(screen.getByTestId(ZibbySectionTestId.StatusButton).querySelector("svg")).toBeNull();
  });

  it("renders a company segment with logo and label and fires onClick", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <ZibbySection ariaLabel="Zibby" status="run">
        <ZibbySectionOrbButton aria-label="Ask Zibby" orb={<i>o</i>}>
          Zibby
        </ZibbySectionOrbButton>
        <ZibbySectionStatusButton aria-label="Status" label="Running" />
        <ZibbySectionCompanyButton
          aria-label="Active company: Acme"
          label="Acme"
          logo={<i>L</i>}
          onClick={onClick}
        />
      </ZibbySection>,
    );
    expect(screen.getByTestId(ZibbySectionTestId.CompanyLogo)).toHaveTextContent("L");
    const button = screen.getByTestId(ZibbySectionTestId.CompanyButton);
    expect(button).toHaveTextContent("Acme");
    expect(button).toHaveAccessibleName("Active company: Acme");
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("compact company segment shows only the logo", () => {
    render(
      <ZibbySection ariaLabel="Zibby" status="run">
        <ZibbySectionCompanyButton aria-label="Active company: Acme" logo={<i>L</i>} />
      </ZibbySection>,
    );
    expect(screen.getByTestId(ZibbySectionTestId.CompanyButton)).toHaveTextContent(/^L$/);
  });
});
