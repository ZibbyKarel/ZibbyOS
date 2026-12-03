import { screen, renderWithProviders as wrap } from "../../../test/render";
import { describe, expect, it } from "vitest";
import { OperatorTodosPanel, OperatorTodosPanelTestId } from "./OperatorTodosPanel";

describe("OperatorTodosPanel", () => {
  it("lists every manual item under a counted title", () => {
    wrap(
      <OperatorTodosPanel
        todos={{ phase: "act", artifact: "act-report.md", items: ["share to story", "DM code"] }}
      />,
    );
    expect(screen.getByTestId(OperatorTodosPanelTestId.Root)).toHaveTextContent(
      "Zbývá na tobě (2) — z act-report.md",
    );
    expect(screen.getAllByTestId(OperatorTodosPanelTestId.Item).map((n) => n.textContent)).toEqual([
      "• share to story",
      "• DM code",
    ]);
  });

  it("renders nothing without todos", () => {
    wrap(<OperatorTodosPanel todos={undefined} />);
    expect(screen.queryByTestId(OperatorTodosPanelTestId.Root)).toBeNull();
  });
});
