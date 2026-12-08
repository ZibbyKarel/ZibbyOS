import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import { Button, ButtonTestId } from "./Button";

describe("Button", () => {
  it("renders its label", () => {
    render(<Button>Spustit</Button>);
    expect(screen.getByTestId(ButtonTestId.Root)).toHaveAccessibleName("Spustit");
  });

  it("squares the joined side of a split-button segment", () => {
    render(<Button joined="start">Run</Button>);
    const root = screen.getByTestId(ButtonTestId.Root);
    expect(root).toHaveClass("rounded-md", "rounded-r-none");
    expect(root).not.toHaveClass("rounded-l-none");
  });

  it("outline keeps an ink hairline", () => {
    render(<Button intent="outline">Edit</Button>);
    expect(screen.getByTestId(ButtonTestId.Root)).toHaveClass("border-ink", "text-ink");
  });

  it("amber is the engaged state: amber text, 50% border, soft fill", () => {
    render(<Button intent="amber">Zamčeno</Button>);
    expect(screen.getByTestId(ButtonTestId.Root)).toHaveClass(
      "text-accent-fg",
      "border-accent-fg/50",
      "bg-accent-soft",
    );
  });

  it("fires onClick", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Spustit</Button>);
    await userEvent.click(screen.getByTestId(ButtonTestId.Root));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("renders a leading icon", () => {
    render(<Button icon="play">Spustit</Button>);
    expect(screen.getByTestId(ButtonTestId.Icon)).toBeInTheDocument();
  });

  it("leads a danger button with an error dot instead of a red fill", () => {
    render(<Button intent="danger">Zamítnout</Button>);
    expect(screen.getByTestId(ButtonTestId.Dot)).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId(ButtonTestId.Root)).toHaveAccessibleName("Zamítnout");
    expect(screen.getByTestId(ButtonTestId.Root)).not.toHaveClass("bg-bad");
  });

  it("renders the solid ink intent as a labelled button", () => {
    render(<Button intent="ink">Aktualizovat vše</Button>);
    expect(screen.getByTestId(ButtonTestId.Root)).toHaveRole("button");
    expect(screen.getByTestId(ButtonTestId.Root)).toHaveAccessibleName("Aktualizovat vše");
  });

  it("renders no dot on non-destructive intents", () => {
    render(<Button intent="secondary">Edit</Button>);
    expect(screen.queryByTestId(ButtonTestId.Dot)).toBeNull();
  });

  it("does not fire when disabled", async () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Spustit
      </Button>,
    );
    await userEvent.click(screen.getByTestId(ButtonTestId.Root));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("carries the inert disabled affordance regardless of intent", () => {
    render(
      <Button disabled intent="primary">
        Spustit
      </Button>,
    );
    const root = screen.getByTestId(ButtonTestId.Root);
    expect(root).toBeDisabled();
    // Neutral, token-driven disabled look — not merely a faded accent fill.
    expect(root).toHaveClass(
      "disabled:cursor-not-allowed",
      "disabled:bg-elevated",
      "disabled:text-foreground-faint",
      "disabled:border-border",
    );
  });

  it("shows a spinner instead of the icon and suppresses clicks when loading", async () => {
    const onClick = vi.fn();
    render(
      <Button loading icon="play" onClick={onClick}>
        Spouštím
      </Button>,
    );
    expect(screen.getByTestId(ButtonTestId.Spinner)).toBeInTheDocument();
    expect(screen.queryByTestId(ButtonTestId.Icon)).toBeNull();
    expect(screen.getByTestId(ButtonTestId.Root)).toHaveAttribute("aria-busy", "true");
    await userEvent.click(screen.getByTestId(ButtonTestId.Root));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("defaults to type=button", () => {
    render(<Button>Spustit</Button>);
    expect(screen.getByTestId(ButtonTestId.Root)).toHaveAttribute("type", "button");
  });

  it("forwards a ref", () => {
    let node: HTMLButtonElement | null = null;
    render(
      <Button
        ref={(el) => {
          node = el;
        }}
      >
        Spustit
      </Button>,
    );
    expect(node).toBeInstanceOf(HTMLButtonElement);
  });
});
