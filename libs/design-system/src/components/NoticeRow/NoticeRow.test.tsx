import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NoticeRow, NoticeRowTestId } from "./NoticeRow";

describe("NoticeRow", () => {
  it("renders title, meta and the optional slots", () => {
    render(
      <NoticeRow
        actions={<button type="button">Analyse</button>}
        icon="warn"
        meta="failed 2 h ago"
        title="Deploy run"
        tone="bad"
        trailing={<button aria-label="Mark as read" type="button" />}
      />,
    );
    expect(screen.getByTestId(NoticeRowTestId.Root)).toHaveTextContent("Deploy run");
    expect(screen.getByTestId(NoticeRowTestId.Meta)).toHaveTextContent("failed 2 h ago");
    expect(screen.getByTestId(NoticeRowTestId.Actions)).toHaveTextContent("Analyse");
    expect(
      within(screen.getByTestId(NoticeRowTestId.Trailing)).getByRole("button"),
    ).toHaveAccessibleName("Mark as read");
  });

  it("omits empty slots and tints an error meta rose", () => {
    const { rerender } = render(<NoticeRow icon="warn" title="x" tone="warn" />);
    expect(screen.queryByTestId(NoticeRowTestId.Meta)).toBeNull();
    expect(screen.queryByTestId(NoticeRowTestId.Actions)).toBeNull();
    expect(screen.queryByTestId(NoticeRowTestId.Trailing)).toBeNull();
    rerender(<NoticeRow metaError icon="warn" meta="boom" title="x" tone="warn" />);
    expect(screen.getByTestId(NoticeRowTestId.Meta).className).toContain("text-bad");
  });
});
