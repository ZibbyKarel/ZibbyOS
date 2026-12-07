import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { Card, CardActions, CardContent, CardFooter, CardHeader, CardTestId } from "./Card";

describe("Card", () => {
  it("renders children", () => {
    render(<Card>Obsah karty</Card>);
    expect(screen.getByTestId(CardTestId.Root)).toHaveTextContent("Obsah karty");
  });

  it("renders the header slot", () => {
    render(<Card header="Nadpis">Obsah</Card>);
    expect(screen.getByTestId(CardTestId.Header)).toHaveTextContent("Nadpis");
  });

  it("renders the footer slot", () => {
    render(<Card footer="Zápatí">Obsah</Card>);
    expect(screen.getByTestId(CardTestId.Footer)).toHaveTextContent("Zápatí");
  });

  it("forwards a ref", () => {
    let node: HTMLDivElement | null = null;
    render(
      <Card
        ref={(el) => {
          node = el;
        }}
      >
        x
      </Card>,
    );
    expect(node).toBeInstanceOf(HTMLDivElement);
  });

  it("applies translucent background, dashed border and shadow", () => {
    render(
      <Card animate="scale" background="panel" borderStyle="dashed" shadow="dropdown">
        x
      </Card>,
    );
    const cls = screen.getByTestId(CardTestId.Root).className;
    expect(cls).toContain("bg-surface-panel");
    expect(cls).toContain("border-dashed");
    expect(cls).toContain("shadow-dropdown");
    expect(cls).toContain("animate-scale-in");
  });

  it("forces a solid --ink border when borderTone is 'ink'", () => {
    render(<Card borderTone="ink">x</Card>);
    expect(screen.getByTestId(CardTestId.Root)).toHaveClass("border-ink");
  });

  it("CardHeader renders its children", () => {
    render(
      <Card>
        <CardHeader>Titulek</CardHeader>
      </Card>,
    );
    expect(screen.getByTestId(CardTestId.Header)).toHaveTextContent("Titulek");
  });

  it("CardContent renders its children", () => {
    render(
      <Card>
        <CardContent>obsah</CardContent>
      </Card>,
    );
    expect(screen.getByTestId(CardTestId.Content)).toHaveTextContent("obsah");
  });

  it("CardFooter renders its children", () => {
    render(
      <Card>
        <CardFooter>zápatí</CardFooter>
      </Card>,
    );
    expect(screen.getByTestId(CardTestId.Footer)).toHaveTextContent("zápatí");
  });

  it("defaults to type=button when rendered as a button, so it never submits a form", () => {
    render(<Card as="button">x</Card>);
    expect(screen.getByTestId(CardTestId.Root)).toHaveAttribute("type", "button");
  });

  it("lets an explicit type win over the default", () => {
    render(
      <Card as="button" type="submit">
        x
      </Card>,
    );
    expect(screen.getByTestId(CardTestId.Root)).toHaveAttribute("type", "submit");
  });

  it("does not render a type attribute when not a button", () => {
    render(<Card>x</Card>);
    expect(screen.getByTestId(CardTestId.Root)).not.toHaveAttribute("type");
  });

  it("renders a state-tinted left edge bar when `edge` is set", () => {
    render(<Card edge="run">x</Card>);
    const root = screen.getByTestId(CardTestId.Root);
    const edge = screen.getByTestId(CardTestId.Edge);
    expect(root).toContainElement(edge);
    expect(edge).toHaveClass("bg-run");
  });

  it("edgeSize sm is 2px; radius xl and borderTone line-2 resolve", () => {
    render(<Card borderTone="line-2" edge="blocked" edgeSize="sm" radius="xl" />);
    expect(screen.getByTestId(CardTestId.Edge)).toHaveClass("w-[2px]");
    expect(screen.getByTestId(CardTestId.Root)).toHaveClass("rounded-xl", "border-line-2");
  });

  it("edge defaults to a 3px left bar; edgeSize lg is 4px; edgeSide top spans the top", () => {
    const { rerender } = render(<Card edge="working" />);
    expect(screen.getByTestId(CardTestId.Edge)).toHaveClass("left-0", "w-[3px]");
    rerender(<Card edge="working" edgeSide="top" edgeSize="lg" />);
    expect(screen.getByTestId(CardTestId.Edge)).toHaveClass("top-0", "h-[4px]");
  });

  it("edge neutral uses the strong-border colour", () => {
    render(<Card edge="neutral" />);
    expect(screen.getByTestId(CardTestId.Edge)).toHaveClass("bg-border-strong");
  });

  it("omits the edge bar by default", () => {
    render(<Card>x</Card>);
    expect(screen.queryByTestId(CardTestId.Edge)).not.toBeInTheDocument();
  });

  it("renders decorative corner marks hidden from assistive tech when `corners` is set", () => {
    render(<Card corners>x</Card>);
    const corners = screen.getAllByTestId(CardTestId.Corner);
    expect(corners).toHaveLength(4);
    for (const corner of corners) {
      expect(corner).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("omits corner marks by default", () => {
    render(<Card>x</Card>);
    expect(screen.queryByTestId(CardTestId.Corner)).not.toBeInTheDocument();
  });

  it("CardActions renders its children via CardFooter", () => {
    render(
      <Card>
        <CardActions>
          <button>OK</button>
        </CardActions>
      </Card>,
    );
    const footer = screen.getByTestId(CardTestId.Footer);
    expect(footer).toHaveTextContent("OK");
  });
});
