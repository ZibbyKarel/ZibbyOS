import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { UsageBlockTestId, UsageBox, UsageGauge, UsageGauges } from "./UsageBlock";

describe("UsageBlock", () => {
  it("gauge shows pct, forecast and reset; progressbar value", () => {
    render(
      <UsageBox>
        <UsageGauges>
          <UsageGauge
            forecast="Runs out in 1 h"
            label="5 h"
            pct={90}
            reset="Resets in 2 h"
            tone="hot"
          />
        </UsageGauges>
      </UsageBox>,
    );
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "90");
    expect(screen.getByTestId(UsageBlockTestId.Gauge)).toHaveTextContent("90 %");
    expect(screen.getByTestId(UsageBlockTestId.Forecast)).toHaveTextContent("Runs out in 1 h");
  });

  it("omits the forecast without data", () => {
    render(<UsageGauge label="x" pct={10} />);
    expect(screen.queryByTestId(UsageBlockTestId.Forecast)).toBeNull();
  });
});
