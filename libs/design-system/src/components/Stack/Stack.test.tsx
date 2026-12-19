import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Row, Stack, StackTestId } from "./Stack";

describe("Stack", () => {
  it("renders as a div by default", () => {
    render(<Stack>x</Stack>);
    expect(screen.getByTestId(StackTestId.Root).nodeName).toBe("DIV");
  });

  it("defaults to column direction", () => {
    render(<Stack>x</Stack>);
    expect(screen.getByTestId(StackTestId.Root).style.flexDirection).toBe("column");
  });

  it("renders row direction", () => {
    render(<Stack direction="row">x</Stack>);
    expect(screen.getByTestId(StackTestId.Root).style.flexDirection).toBe("row");
  });

  it("applies gap from spacing tokens", () => {
    render(<Stack gap="200">x</Stack>);
    expect(screen.getByTestId(StackTestId.Root).style.gap).toBe("var(--sp-200)");
  });

  it("renders as a custom tag via as prop", () => {
    render(
      <Stack as="ul">
        <li>item</li>
      </Stack>,
    );
    expect(screen.getByTestId(StackTestId.Root).nodeName).toBe("UL");
  });

  it("forwards a ref", () => {
    let node: HTMLElement | null = null;
    render(
      <Stack
        ref={(el) => {
          node = el;
        }}
      >
        x
      </Stack>,
    );
    expect(node).not.toBeNull();
  });

  it("sets flexGrow when grow=true", () => {
    render(<Stack grow>x</Stack>);
    expect(screen.getByTestId(StackTestId.Root).style.flexGrow).toBe("1");
  });
});

describe("Row", () => {
  it("defaults to row direction with center alignment", () => {
    render(<Row>x</Row>);
    const el = screen.getByTestId(StackTestId.Root);
    expect(el.style.flexDirection).toBe("row");
    expect(el.style.alignItems).toBe("center");
  });

  it("minH0 lets a flex child shrink below its content", () => {
    render(<Stack minH0>x</Stack>);
    expect(screen.getByTestId(StackTestId.Root).style.minHeight).toBe("0");
  });

  it("minHeight sets a fixed minimum height", () => {
    render(<Stack minHeight="26px">x</Stack>);
    expect(screen.getByTestId(StackTestId.Root).style.minHeight).toBe("26px");
  });

  it("fills its parent's height only with fill", () => {
    const { rerender } = render(<Stack>x</Stack>);
    expect(screen.getByTestId(StackTestId.Root).style.height).toBe("");
    rerender(<Stack fill>x</Stack>);
    expect(screen.getByTestId(StackTestId.Root).style.height).toBe("100%");
  });

  it("Row forwards minH0", () => {
    render(<Row minH0>x</Row>);
    expect(screen.getByTestId(StackTestId.Root).style.minHeight).toBe("0");
  });
});
