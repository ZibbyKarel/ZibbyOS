import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { TimelineRow, TimelineRowTestId } from "./TimelineRow";

describe("TimelineRow", () => {
  it("renders icon, title, failure flag, schedule and countdown", () => {
    render(
      <TimelineRow
        countdown="in 2 h"
        failed="failed 3 h ago"
        icon={<i />}
        schedule="daily 03:00"
        title="Lint vault"
      />,
    );
    expect(screen.getByTestId(TimelineRowTestId.Title)).toHaveTextContent("Lint vault");
    expect(screen.getByTestId(TimelineRowTestId.Flag)).toHaveTextContent("failed 3 h ago");
    expect(screen.getByTestId(TimelineRowTestId.Schedule)).toHaveTextContent("daily 03:00");
    expect(screen.getByTestId(TimelineRowTestId.Countdown)).toHaveTextContent("in 2 h");
  });

  it("is a button reporting hover and focus intent", async () => {
    const onClick = vi.fn();
    const onActive = vi.fn();
    render(<TimelineRow icon={<i />} onActive={onActive} onClick={onClick} title="x" />);
    const row = screen.getByTestId(TimelineRowTestId.Root);
    expect(row).toHaveRole("button");
    await userEvent.hover(row);
    expect(onActive).toHaveBeenLastCalledWith(true);
    await userEvent.unhover(row);
    expect(onActive).toHaveBeenLastCalledWith(false);
    await userEvent.click(row);
    expect(onClick).toHaveBeenCalledOnce();
  });
});
