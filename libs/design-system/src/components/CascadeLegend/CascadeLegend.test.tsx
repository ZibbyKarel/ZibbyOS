import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { CascadeLegend, CascadeLegendTestId } from "./CascadeLegend";

describe("CascadeLegend", () => {
  it("shows the three levels and the cascade notation", () => {
    render(<CascadeLegend count={4} />);
    expect(screen.getByTestId(`${CascadeLegendTestId.Level}-semi`)).toHaveTextContent("Semi-auto");
    expect(screen.getByTestId(CascadeLegendTestId.Inherit)).toHaveTextContent("inherited");
    expect(screen.getByTestId(CascadeLegendTestId.Overridden)).toHaveTextContent("Auto");
    expect(screen.getByTestId(CascadeLegendTestId.Own)).toHaveTextContent("4");
  });

  it("takes every label from props", () => {
    render(
      <CascadeLegend
        inherit="dědí se"
        levels={{ manual: "Ručně", semi: "Poloautomat", auto: "Automat" }}
        overridden="přebito"
        own="vlastní"
      />,
    );
    expect(screen.getByTestId(`${CascadeLegendTestId.Level}-manual`)).toHaveTextContent("Ručně");
    expect(screen.getByTestId(CascadeLegendTestId.Overridden)).toHaveTextContent("Automatpřebito");
  });
});
