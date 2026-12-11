import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PatternCard, PatternCardTestId } from "./PatternCard";

describe("PatternCard", () => {
  it("renders the number column, rule, scope and refs", () => {
    render(
      <PatternCard
        count={3}
        countLabel="evidence"
        refs={["#12", "#14"]}
        rule="Always run lint before push."
        scope="project · active"
      />,
    );
    expect(screen.getByTestId(PatternCardTestId.Evidence)).toHaveTextContent("3");
    expect(screen.getByTestId(PatternCardTestId.Status)).toHaveTextContent("evidence");
    expect(screen.getByTestId(PatternCardTestId.Scope)).toHaveTextContent("project · active");
    expect(screen.getByTestId(PatternCardTestId.Rule)).toHaveTextContent(
      "Always run lint before push.",
    );
    expect(screen.getByTestId(PatternCardTestId.Refs)).toHaveTextContent("#12 · #14");
  });

  it("links an object ref to its evidence in a new tab", () => {
    render(
      <PatternCard
        count={1}
        countLabel="evidence"
        refs={[{ label: "#7", href: "https://github.com/a/b/pull/7" }, "#9"]}
        rule="r"
        scope="s"
      />,
    );
    const link = screen.getByTestId(PatternCardTestId.RefLink);
    expect(link).toHaveTextContent("#7");
    expect(link).toHaveAttribute("href", "https://github.com/a/b/pull/7");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByTestId(PatternCardTestId.Refs)).toHaveTextContent("#7 · #9");
  });

  it("shows the Accepted tag in place of the label for a promoted pattern", () => {
    render(
      <PatternCard
        accepted
        acceptedLabel="Accepted"
        count={2}
        countLabel="evidence"
        rule="R"
        scope="global"
      />,
    );
    expect(screen.getByTestId(PatternCardTestId.Status)).toHaveTextContent("Accepted");
    expect(screen.queryByTestId(PatternCardTestId.Refs)).toBeNull();
  });

  it("fires onAccept / onDismiss", () => {
    const onAccept = vi.fn();
    const onDismiss = vi.fn();
    render(
      <PatternCard
        count={1}
        countLabel="evidence"
        onAccept={onAccept}
        onDismiss={onDismiss}
        rule="Rule text"
        scope="project"
      />,
    );
    screen.getByTestId(PatternCardTestId.Accept).click();
    screen.getByTestId(PatternCardTestId.Dismiss).click();
    expect(onAccept).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("renders no action buttons when neither handler is given", () => {
    render(<PatternCard count={1} countLabel="evidence" rule="Rule" scope="X" />);
    expect(screen.queryByTestId(PatternCardTestId.Accept)).toBeNull();
    expect(screen.queryByTestId(PatternCardTestId.Dismiss)).toBeNull();
  });
});
