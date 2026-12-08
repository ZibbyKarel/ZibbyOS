import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import {
  type CascadeColumn,
  type CascadeGroup,
  CascadeMatrix,
  CascadeMatrixTestId as T,
} from "./CascadeMatrix";

function setup(
  over: { onPick?: ReturnType<typeof vi.fn>; onSelect?: () => void; pick?: () => void } = {},
) {
  const onPick = over.onPick ?? vi.fn();
  const columns: CascadeColumn[] = [
    {
      key: "root",
      type: "Everywhere",
      name: "base",
      onSelect: over.onSelect,
      selectAriaLabel: "Go to base",
    },
    {
      key: "team",
      type: "team",
      name: "Frontend",
      current: true,
      picker: {
        title: "Pick project",
        ariaLabel: "Projects",
        items: [
          {
            key: "os",
            label: "ZibbyOS",
            meta: "2 own",
            current: true,
            onSelect: over.pick ?? (() => {}),
          },
        ],
      },
    },
  ];
  const groups: CascadeGroup[] = [
    {
      key: "git",
      label: "Git",
      rows: [
        {
          key: "push",
          label: "Push",
          onPick,
          result: "semi",
          cells: [
            {
              value: "auto",
              outLevel: "auto",
              struck: true,
              editable: true,
              ariaLabel: "Push in base",
              menuHeader: "Changes base",
            },
            {
              inLevel: "auto",
              outLevel: "semi",
              editable: true,
              ariaLabel: "Push in team",
              inheritLabel: "Inherit · base: Auto",
            },
          ],
        },
        {
          key: "merge",
          label: "Merge",
          lockedHint: "Capped at semi",
          result: "manual",
          cells: [
            { value: "manual", outLevel: "manual", ariaLabel: "Merge in base" },
            { inLevel: "manual", ariaLabel: "Merge in team" },
          ],
        },
      ],
    },
  ];
  render(
    <CascadeMatrix
      ariaLabel="Levels"
      columns={columns}
      firstHead={{ small: "Action", label: "2 actions" }}
      groups={groups}
      result={{ small: "Applies", label: "result" }}
    />,
  );
  return { onPick };
}

describe("CascadeMatrix", () => {
  it("renders heads, rows, cells, result and group header", () => {
    setup();
    expect(screen.getByTestId(`${T.Head}-team`)).toHaveTextContent("Frontend");
    expect(screen.getByTestId(`${T.Head}-result`)).toHaveTextContent("Applies");
    expect(screen.getByTestId(`${T.GroupHead}-git`)).toHaveTextContent("Git");
    expect(screen.getByTestId(`${T.Result}-push`)).toHaveTextContent("Semi-auto");
    expect(screen.getByTestId(`${T.Cell}-push-root`)).toHaveTextContent("Auto");
    expect(screen.getByRole("table", { name: "Levels" })).toBeInTheDocument();
  });

  it("opens the level menu, picks a level and closes", () => {
    const { onPick } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Push in base" }));
    expect(screen.getByTestId(`${T.LevelMenu}-push-root`)).toHaveTextContent("Changes base");
    expect(screen.getByTestId(`${T.LevelOption}-auto`)).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId(`${T.LevelOption}-semi`));
    expect(onPick).toHaveBeenCalledWith("root", "semi");
    expect(screen.queryByTestId(`${T.LevelMenu}-push-root`)).not.toBeInTheDocument();
  });

  it("offers inherit as undefined and keeps one menu open at a time", () => {
    const { onPick } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Push in base" }));
    fireEvent.click(screen.getByRole("button", { name: "Push in team" }));
    expect(screen.queryByTestId(`${T.LevelMenu}-push-root`)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(T.Inherit));
    expect(onPick).toHaveBeenCalledWith("team", undefined);
  });

  it("marks Inherit pressed when the cell has no own value", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Push in team" }));
    expect(screen.getByTestId(T.Inherit)).toHaveAttribute("aria-pressed", "true");
    for (const level of ["manual", "semi", "auto"])
      expect(screen.getByTestId(`${T.LevelOption}-${level}`)).toHaveAttribute(
        "aria-pressed",
        "false",
      );
  });

  it("closes on Escape and on outside click", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Push in base" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId(`${T.LevelMenu}-push-root`)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Push in base" }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId(`${T.LevelMenu}-push-root`)).not.toBeInTheDocument();
  });

  it("opens the child picker from the head arrow", () => {
    const pick = vi.fn();
    setup({ pick });
    fireEvent.click(screen.getByTestId(`${T.Arrow}-team`));
    expect(screen.getByTestId(`${T.Picker}-team`)).toHaveTextContent("Pick project");
    fireEvent.click(screen.getByTestId(`${T.PickerItem}-os`));
    expect(pick).toHaveBeenCalled();
    expect(screen.queryByTestId(`${T.Picker}-team`)).not.toBeInTheDocument();
  });

  it("navigates from an ancestor head and does not make read-only cells interactive", () => {
    const onSelect = vi.fn();
    setup({ onSelect });
    fireEvent.click(screen.getByRole("button", { name: "Go to base" }));
    expect(onSelect).toHaveBeenCalled();
    expect(screen.getByTestId(`${T.Cell}-merge-root`).querySelector("button")).toBeNull();
    expect(screen.getByRole("button", { name: "Capped at semi" })).toBeInTheDocument();
  });

  it("draws half-lines from in/out levels and fills the current column chip", () => {
    setup();
    const cell = screen.getByTestId(`${T.Cell}-push-team`);
    expect(cell.querySelector("[data-line=in]")).toHaveClass("bg-accent");
    expect(cell.querySelector("[data-line=out]")).toHaveClass("bg-state-work");
    expect(screen.getByTestId(`${T.Cell}-push-root`).querySelector("[data-line=in]")).toBeNull();
  });

  it("omits the head and result column when not asked for", () => {
    render(
      <CascadeMatrix
        ariaLabel="Branches"
        columns={[{ key: "l", type: "", name: "", current: true }]}
        groups={[
          {
            key: "b",
            label: "Branches",
            rows: [
              {
                key: "main",
                label: "main",
                cells: [{ value: "manual", ariaLabel: "main" }],
                trailing: <b>x</b>,
              },
            ],
          },
        ]}
      />,
    );
    expect(screen.queryByTestId(`${T.Head}-l`)).not.toBeInTheDocument();
    expect(screen.queryByTestId(`${T.Result}-main`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`${T.Row}-main`)).toHaveTextContent("x");
  });
});
