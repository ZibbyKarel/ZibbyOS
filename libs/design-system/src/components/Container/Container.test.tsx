import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Container, ContainerTestId } from "./Container";

describe("Container", () => {
  it("renders as a div by default", () => {
    render(<Container>x</Container>);
    expect(screen.getByTestId(ContainerTestId.Root).nodeName).toBe("DIV");
  });

  it("tint paints a soft panel-2 wash", () => {
    render(<Container tint="panel-2" />);
    expect(screen.getByTestId(ContainerTestId.Root).style.background).toContain("panel-2");
  });

  it("tint done paints a soft done-state wash", () => {
    render(<Container tint="done" />);
    expect(screen.getByTestId(ContainerTestId.Root).style.background).toContain("state-done");
  });

  it("renders as a custom tag via as prop", () => {
    render(<Container as="section">x</Container>);
    expect(screen.getByTestId(ContainerTestId.Root).nodeName).toBe("SECTION");
  });

  it("applies uniform padding from spacing tokens", () => {
    render(<Container padding="200">x</Container>);
    expect(screen.getByTestId(ContainerTestId.Root).style.padding).toContain("var(--sp-200)");
  });

  it("applies width and height", () => {
    render(
      <Container height="50px" width="100px">
        x
      </Container>,
    );
    const el = screen.getByTestId(ContainerTestId.Root);
    expect(el.style.width).toBe("100px");
    expect(el.style.height).toBe("50px");
  });

  it("sets flexGrow when grow=true", () => {
    render(<Container grow>x</Container>);
    expect(screen.getByTestId(ContainerTestId.Root).style.flexGrow).toBe("1");
  });

  it("forwards a ref", () => {
    let node: HTMLElement | null = null;
    render(
      <Container
        ref={(el) => {
          node = el;
        }}
      >
        x
      </Container>,
    );
    expect(node).not.toBeNull();
  });
});
