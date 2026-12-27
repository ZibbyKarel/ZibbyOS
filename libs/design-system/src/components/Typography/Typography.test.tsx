import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { Typography, TypographyTestId } from "./Typography";

describe("Typography", () => {
  it("renders its children", () => {
    render(<Typography type="text">Ahoj</Typography>);
    expect(screen.getByTestId(TypographyTestId.Root)).toHaveTextContent("Ahoj");
  });

  it("clamps to the given number of lines", () => {
    render(
      <Typography lines={3} type="text">
        A
      </Typography>,
    );
    expect(screen.getByTestId(TypographyTestId.Root)).toHaveClass("line-clamp-3", "wrap-anywhere");
  });

  it("maps each type to the right element", () => {
    const { rerender } = render(<Typography type="pageTitle">A</Typography>);
    expect(screen.getByTestId(TypographyTestId.Root).tagName).toBe("H1");

    rerender(<Typography type="title">A</Typography>);
    expect(screen.getByTestId(TypographyTestId.Root).tagName).toBe("H2");

    rerender(<Typography type="subtitle">A</Typography>);
    expect(screen.getByTestId(TypographyTestId.Root).tagName).toBe("H3");

    rerender(<Typography type="note">A</Typography>);
    expect(screen.getByTestId(TypographyTestId.Root).tagName).toBe("DIV");
  });

  it("exposes the page title as a heading for a11y", () => {
    render(<Typography type="pageTitle">Přehled</Typography>);
    const el = screen.getByTestId(TypographyTestId.Root);
    expect(el).toHaveRole("heading");
    expect(el).toHaveAccessibleName("Přehled");
    expect(el.tagName).toBe("H1");
  });

  it("applies secondary variant class", () => {
    render(
      <Typography type="text" variant="secondary">
        A
      </Typography>,
    );
    expect(screen.getByTestId(TypographyTestId.Root).className).toContain("text-foreground-dim");
  });

  it("defaults to the primary variant class", () => {
    render(<Typography type="text">A</Typography>);
    expect(screen.getByTestId(TypographyTestId.Root).className).toContain("text-foreground");
  });

  it("applies a semantic tone over the variant colour", () => {
    render(
      <Typography tone="ok" type="note">
        A
      </Typography>,
    );
    const el = screen.getByTestId(TypographyTestId.Root);
    expect(el.className).toContain("text-ok");
    expect(el.className).not.toContain("text-foreground");
  });

  it("overrides the rendered element via as", () => {
    render(
      <Typography as="span" type="note">
        A
      </Typography>,
    );
    expect(screen.getByTestId(TypographyTestId.Root).tagName).toBe("SPAN");
  });

  it("applies size, mono and truncate", () => {
    render(
      <Typography mono truncate size="xs" type="note">
        A
      </Typography>,
    );
    const el = screen.getByTestId(TypographyTestId.Root);
    expect(el.className).toContain("font-mono");
    expect(el.className).not.toContain("uppercase");
    expect(el.className).toContain("truncate");
    expect(el.style.fontSize).toBe("var(--text-xs)");
  });

  it("renders caps as a sans 500 / .06em overline, overriding mono and tracking", () => {
    render(
      <Typography mono uppercase size="2xs" tracking="wide" type="note">
        A
      </Typography>,
    );
    const el = screen.getByTestId(TypographyTestId.Root);
    expect(el.className).toContain("uppercase");
    expect(el.className).toContain("font-sans");
    expect(el.className).not.toContain("font-mono");
    expect(el.className).toContain("font-medium");
    expect(el.style.letterSpacing).toBe("0.06em");
  });

  it("forwards a ref", () => {
    let node: HTMLElement | null = null;
    render(
      <Typography
        ref={(el) => {
          node = el;
        }}
        type="title"
      >
        A
      </Typography>,
    );
    expect(node).toBeInstanceOf(HTMLHeadingElement);
  });

  it("passes through arbitrary props and sets the root testid", () => {
    render(
      <Typography aria-label="poznámka" type="note">
        A
      </Typography>,
    );
    const el = screen.getByTestId(TypographyTestId.Root);
    expect(el).toHaveAttribute("aria-label", "poznámka");
  });

  it("renders the Bridge sans scale at an exact px size", () => {
    const { rerender } = render(<Typography type="display">A</Typography>);
    expect(screen.getByTestId(TypographyTestId.Root).style.fontSize).toBe("30px");

    rerender(<Typography type="h1">A</Typography>);
    let el = screen.getByTestId(TypographyTestId.Root);
    expect(el.tagName).toBe("H1");
    expect(el.style.fontSize).toBe("30px");
    expect(el.style.letterSpacing).toBe("-0.03em");

    rerender(<Typography type="metric">A</Typography>);
    el = screen.getByTestId(TypographyTestId.Root);
    expect(el.style.fontSize).toBe("20px");
    expect(el.style.fontVariantNumeric).toBe("tabular-nums");
  });

  it("renders the system voice: a sans sentence-case wordmark, a mono `code`", () => {
    const { rerender } = render(<Typography type="wordmark">Zibbyos</Typography>);
    let el = screen.getByTestId(TypographyTestId.Root);
    expect(el.className).not.toContain("font-mono");
    expect(el.className).not.toContain("uppercase");
    expect(el.style.fontSize).toBe("13px");
    expect(el.style.letterSpacing).toBe("-0.01em");

    rerender(<Typography type="code">agent-07</Typography>);
    el = screen.getByTestId(TypographyTestId.Root);
    expect(el.className).toContain("font-mono");
    expect(el.className).not.toContain("uppercase");
    expect(el.style.fontSize).toBe("11.5px");
  });

  it("renders `title` as the widget-t1 heading (15px)", () => {
    render(<Typography type="title">A</Typography>);
    const el = screen.getByTestId(TypographyTestId.Root);
    expect(el.tagName).toBe("H2");
    expect(el.style.fontSize).toBe("15px");
  });

  it("wrapAnywhere breaks long unbroken words", () => {
    render(
      <Typography wrapAnywhere type="body">
        feature/very-long-branch-name-without-spaces
      </Typography>,
    );
    expect(screen.getByTestId(TypographyTestId.Root).className).toContain("wrap-anywhere");
  });
});
