import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { render } from "../../utils/testRender";
import { APP_FRAME_MAIN_CONTENT_ID, AppFrame, AppFrameTestId } from "./AppFrame";

describe("AppFrame", () => {
  it("renders the header, subnav, rail and children slots", () => {
    render(
      <AppFrame
        header={<div>The header</div>}
        rail={<div>The rail</div>}
        subnav={<div>The subnav</div>}
      >
        <div>The content</div>
      </AppFrame>,
    );
    expect(screen.getByTestId(AppFrameTestId.Header)).toHaveTextContent("The header");
    expect(screen.getByTestId(AppFrameTestId.SubNav)).toHaveTextContent("The subnav");
    expect(screen.getByTestId(AppFrameTestId.Rail)).toHaveTextContent("The rail");
    expect(screen.getByTestId(AppFrameTestId.Main)).toHaveTextContent("The content");
  });

  it("omits the subnav, rail and dock slots when not provided", () => {
    render(<AppFrame header={<div>Header</div>}>Content</AppFrame>);
    expect(screen.queryByTestId(AppFrameTestId.SubNav)).toBeNull();
    expect(screen.queryByTestId(AppFrameTestId.Rail)).toBeNull();
    expect(screen.queryByTestId(AppFrameTestId.Dock)).toBeNull();
  });

  it("caps content width unless fullWidth/fullBleed; scrolls main by default, full-height + no scroll when fullBleed", () => {
    const { rerender } = render(<AppFrame header={<div>Header</div>}>Content</AppFrame>);
    const main = screen.getByTestId(AppFrameTestId.Main);
    const wrapper = main.firstElementChild as HTMLElement;
    expect(main.className).toContain("overflow-y-auto");
    expect(wrapper.className).toContain("max-w-[1440px]");
    expect(wrapper.className).toContain("w-full");
    expect(wrapper.className).not.toContain("h-full");
    rerender(
      <AppFrame fullWidth header={<div>Header</div>}>
        Content
      </AppFrame>,
    );
    expect((main.firstElementChild as HTMLElement).className).not.toContain("max-w-");
    rerender(
      <AppFrame fullBleed header={<div>Header</div>}>
        Content
      </AppFrame>,
    );
    expect(main.className).toContain("overflow-hidden");
    expect(main.className).not.toContain("overflow-y-auto");
    expect(main.firstElementChild?.className).not.toContain("max-w-");
    expect(main.firstElementChild?.className).toContain("h-full");
  });

  it("renders the dock slot", () => {
    render(
      <AppFrame dock={<div>The dock</div>} header={<div>Header</div>}>
        Content
      </AppFrame>,
    );
    expect(screen.getByTestId(AppFrameTestId.Dock)).toHaveTextContent("The dock");
  });

  it("renders the main landmark with the shared skip-link target id", () => {
    render(<AppFrame header={<div>Header</div>}>Content</AppFrame>);
    expect(screen.getByTestId(AppFrameTestId.Main)).toHaveAttribute(
      "id",
      APP_FRAME_MAIN_CONTENT_ID,
    );
  });

  it("renders a skip link pointing at the main landmark", () => {
    render(<AppFrame header={<div>Header</div>}>Content</AppFrame>);
    const link = screen.getByTestId(AppFrameTestId.SkipLink);
    expect(link).toHaveAttribute("href", `#${APP_FRAME_MAIN_CONTENT_ID}`);
    expect(link).toHaveTextContent("Skip to main content");
  });

  it("accepts a custom skip-link label", () => {
    render(
      <AppFrame header={<div>Header</div>} skipLinkLabel="Přeskočit na obsah">
        Content
      </AppFrame>,
    );
    expect(screen.getByTestId(AppFrameTestId.SkipLink)).toHaveTextContent("Přeskočit na obsah");
  });

  it("sizes the body grid to a content-sized rail column only when a rail is present", () => {
    const { rerender } = render(
      <AppFrame header={<div>Header</div>} rail={<div>Rail</div>}>
        Content
      </AppFrame>,
    );
    expect(screen.getByTestId(AppFrameTestId.Body).className).toContain(
      "grid-cols-[auto_minmax(0,1fr)]",
    );
    rerender(<AppFrame header={<div>Header</div>}>Content</AppFrame>);
    expect(screen.getByTestId(AppFrameTestId.Body).className).toContain("grid-cols-1");
  });

  it("pins its single column to minmax(0,1fr) so a wide header can never widen the frame", () => {
    render(
      <AppFrame header={<div>header</div>}>
        <p>content</p>
      </AppFrame>,
    );
    // An implicit `auto` track grows to the header's min-content width, which
    // clipped page content off a 390px viewport (ZB-14 finding).
    expect(screen.getByTestId(AppFrameTestId.Root)).toHaveStyle({
      gridTemplateColumns: "minmax(0,1fr)",
    });
  });

  it("gives <main> the flexible row when there is no subnav", () => {
    render(
      <AppFrame header={<div>h</div>}>
        <div>c</div>
      </AppFrame>,
    );
    expect(screen.getByTestId(AppFrameTestId.Main).parentElement).toHaveStyle({
      gridTemplateRows: "minmax(0,1fr)",
    });
  });

  it("gives the notice its own row above <main>, which keeps the flexible one", () => {
    render(
      <AppFrame header={<div>h</div>} notice={<p>down</p>} subnav={<nav>s</nav>}>
        <div>c</div>
      </AppFrame>,
    );
    expect(screen.getByTestId(AppFrameTestId.Notice)).toHaveTextContent("down");
    expect(screen.getByTestId(AppFrameTestId.Main).parentElement).toHaveStyle({
      gridTemplateRows: "min-content min-content minmax(0,1fr)",
    });
  });

  it("draws the top stripe over the header only when `stripe` is set", () => {
    const { rerender } = render(<AppFrame header={<div>Header</div>}>Content</AppFrame>);
    expect(screen.queryByTestId(AppFrameTestId.Stripe)).toBeNull();
    rerender(
      <AppFrame stripe header={<div>Header</div>}>
        Content
      </AppFrame>,
    );
    const stripe = screen.getByTestId(AppFrameTestId.Stripe);
    expect(stripe).toHaveAttribute("aria-hidden", "true");
    expect(stripe.parentElement).toBe(screen.getByTestId(AppFrameTestId.Header));
  });
});
