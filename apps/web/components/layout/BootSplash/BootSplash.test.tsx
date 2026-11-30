import { afterEach, describe, expect, it } from "vitest";
import { SplashTestId } from "@zibby/design-system";
import { renderWithProviders, screen } from "../../../test/render";
import { BootSplash } from "./BootSplash";

const originalTop = Object.getOwnPropertyDescriptor(window, "top");

describe("BootSplash", () => {
  afterEach(() => {
    if (originalTop) Object.defineProperty(window, "top", originalTop);
  });

  it("shows the splash over the app in a top-level window", () => {
    renderWithProviders(<BootSplash>obsah</BootSplash>);
    expect(screen.getByTestId(SplashTestId.Root)).toBeInTheDocument();
    expect(screen.getByText("obsah")).toBeInTheDocument();
  });

  it("renders only the app inside a frame (the chat's page panel)", () => {
    Object.defineProperty(window, "top", { value: {}, configurable: true });
    renderWithProviders(<BootSplash>obsah</BootSplash>);
    expect(screen.queryByTestId(SplashTestId.Root)).toBeNull();
    expect(screen.getByText("obsah")).toBeInTheDocument();
  });
});
