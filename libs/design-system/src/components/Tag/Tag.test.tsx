import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Tag, TagTestId } from "./Tag";

describe("Tag", () => {
  it("renders its content", () => {
    render(<Tag tone="ok">hotovo</Tag>);
    expect(screen.getByTestId(TagTestId.Root)).toHaveTextContent("hotovo");
  });

  it("renders as a span", () => {
    render(<Tag>test</Tag>);
    expect(screen.getByTestId(TagTestId.Root).tagName).toBe("SPAN");
  });

  it("forwards a ref", () => {
    let node: HTMLSpanElement | null = null;
    render(
      <Tag
        ref={(el) => {
          node = el;
        }}
      >
        ref
      </Tag>,
    );
    expect(node).toBeInstanceOf(HTMLSpanElement);
  });

  it("renders the run tone", () => {
    render(<Tag tone="run">běží</Tag>);
    expect(screen.getByTestId(TagTestId.Root)).toHaveClass("text-run");
  });

  it("is a borderless rounded tag, neutral by default", () => {
    render(<Tag>plain</Tag>);
    const root = screen.getByTestId(TagTestId.Root);
    expect(root).toHaveClass("rounded-sm", "h-[20px]", "text-ink-2", "font-sans");
    expect(root.className).not.toMatch(/\bborder\b/);
  });

  it("renders thinking as sky", () => {
    render(<Tag tone="thinking">přemýšlí</Tag>);
    expect(screen.getByTestId(TagTestId.Root)).toHaveClass("text-state-think");
  });

  it("uses mono only when asked (machine data)", () => {
    render(<Tag mono>a1b2c3d</Tag>);
    expect(screen.getByTestId(TagTestId.Root)).toHaveClass("font-mono");
  });

  it("renders a risk tone palette", () => {
    render(<Tag tone="payment">payment</Tag>);
    expect(screen.getByTestId(TagTestId.Root)).toHaveClass("text-risk-payment");
  });

  it("renders a leading icon when provided", () => {
    render(
      <Tag icon="dollar" tone="payment">
        payment
      </Tag>,
    );
    expect(
      within(screen.getByTestId(TagTestId.Root)).getByTestId(TagTestId.Icon),
    ).toBeInTheDocument();
  });

  it("omits the icon when none is given", () => {
    render(<Tag tone="neutral">plain</Tag>);
    expect(screen.queryByTestId(TagTestId.Icon)).not.toBeInTheDocument();
  });

  it("never renders caps", () => {
    render(<Tag tone="run">běží</Tag>);
    expect(screen.getByTestId(TagTestId.Root)).not.toHaveClass("uppercase");
  });
});
