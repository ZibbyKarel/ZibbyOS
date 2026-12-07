import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../utils/testRender";
import {
  ZibbySessionBreadcrumb,
  ZibbySessionContext,
  ZibbySessionPanel,
  ZibbySessionPanelTestId,
  ZibbySessionSection,
  ZibbySubagentGroup,
  ZibbySubagentRow,
} from "./ZibbySessionPanel";

describe("ZibbySessionPanel", () => {
  it("renders the header (title, summary, hide), the sections and the footer", async () => {
    const onHide = vi.fn();
    render(
      <ZibbySessionPanel
        footer={<i>ctx</i>}
        hideLabel="Hide panel (⌘.)"
        label="Session panel"
        onHide={onHide}
        summary="3 agents · 4 pinned"
        title="Session"
      >
        <b>body</b>
      </ZibbySessionPanel>,
    );
    expect(screen.getByTestId(ZibbySessionPanelTestId.Root)).toHaveAccessibleName("Session panel");
    expect(screen.getByTestId(ZibbySessionPanelTestId.Title)).toHaveTextContent("Session");
    expect(screen.getByTestId(ZibbySessionPanelTestId.Summary)).toHaveTextContent(
      "3 agents · 4 pinned",
    );
    expect(screen.getByTestId(ZibbySessionPanelTestId.Scroll)).toHaveTextContent("body");
    expect(screen.getByTestId(ZibbySessionPanelTestId.Footer)).toHaveTextContent("ctx");
    const hide = screen.getByTestId(ZibbySessionPanelTestId.Hide);
    expect(hide).toHaveAccessibleName("Hide panel (⌘.)");
    await userEvent.click(hide);
    expect(onHide).toHaveBeenCalledOnce();
  });

  it("omits the hide button without onHide", () => {
    render(<ZibbySessionPanel />);
    expect(screen.queryByTestId(ZibbySessionPanelTestId.Hide)).toBeNull();
  });
});

describe("ZibbySessionSection", () => {
  it("toggles its body from the header button", async () => {
    render(
      <ZibbySessionSection count="2 running" id="agents" label="Subagents">
        <i>rows</i>
      </ZibbySessionSection>,
    );
    const toggle = screen.getByTestId(`${ZibbySessionPanelTestId.SectionToggle}-agents`);
    const body = screen.getByTestId(`${ZibbySessionPanelTestId.SectionBody}-agents`);
    expect(screen.getByTestId(`${ZibbySessionPanelTestId.SectionCount}-agents`)).toHaveTextContent(
      "2 running",
    );
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(body).toBeVisible();
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(body).not.toBeVisible();
  });

  it("starts collapsed with defaultCollapsed", () => {
    render(<ZibbySessionSection defaultCollapsed id="x" label="X" />);
    expect(screen.getByTestId(`${ZibbySessionPanelTestId.SectionToggle}-x`)).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});

describe("ZibbySubagentGroup / Row", () => {
  it("renders a group header and a selectable row", async () => {
    const onSelect = vi.fn();
    render(
      <ZibbySubagentGroup live elapsed="2:14" icon="run" meta="phase 3/5" title="Delivery">
        <ZibbySubagentRow
          active
          elapsed="0:45"
          meta="sonnet"
          name="coder"
          onSelect={onSelect}
          selectLabel="Open coder"
          tone="working"
        />
        <ZibbySubagentRow dim name="review" tone="idle" />
      </ZibbySubagentGroup>,
    );
    expect(screen.getByTestId(ZibbySessionPanelTestId.GroupHeader)).toHaveTextContent(
      "Deliveryphase 3/52:14",
    );
    const [first, second] = screen.getAllByTestId(ZibbySessionPanelTestId.Row);
    expect(first).toHaveRole("button");
    expect(first).toHaveAccessibleName("Open coder");
    expect(first).toHaveAttribute("aria-current", "true");
    expect(second).not.toHaveRole("button");
    await userEvent.click(first!);
    expect(onSelect).toHaveBeenCalledOnce();
  });
});

describe("ZibbySessionContext", () => {
  it("renders the value, a meter at the fill and the action; warn flags the region", () => {
    const { rerender } = render(
      <ZibbySessionContext caption="Context" detail="/ 200k · 64 %" fill={0.64} value="128k" />,
    );
    const root = screen.getByTestId(ZibbySessionPanelTestId.Context);
    expect(root).toHaveTextContent("Context128k/ 200k · 64 %");
    expect(root).toHaveAttribute("data-warn", "false");
    expect(screen.getByTestId(ZibbySessionPanelTestId.ContextBar)).toHaveAttribute(
      "aria-valuenow",
      "64",
    );
    rerender(
      <ZibbySessionContext
        warn
        action={<button type="button">Compact</button>}
        caption="Context"
        fill={0.86}
        value="172k"
      />,
    );
    expect(screen.getByTestId(ZibbySessionPanelTestId.Context)).toHaveAttribute(
      "data-warn",
      "true",
    );
    expect(screen.getByTestId(ZibbySessionPanelTestId.Context)).toHaveTextContent("Compact");
  });
});

describe("ZibbySessionBreadcrumb", () => {
  it("goes back, shows the position and steps prev / next", async () => {
    const onBack = vi.fn();
    const onPrev = vi.fn();
    const onNext = vi.fn();
    render(
      <ZibbySessionBreadcrumb
        backLabel="Session"
        current="Delivery run"
        nextLabel="Next pinned (↓)"
        onBack={onBack}
        onNext={onNext}
        onPrev={onPrev}
        position={{ index: 1, total: 4 }}
        prevLabel="Previous pinned (↑)"
        trail={["Pinned"]}
      />,
    );
    expect(screen.getByTestId(ZibbySessionPanelTestId.Breadcrumb)).toHaveTextContent(
      "Session/Pinned/Delivery run",
    );
    expect(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbPosition)).toHaveTextContent(
      "1 / 4",
    );
    await userEvent.click(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbBack));
    await userEvent.click(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbPrev));
    await userEvent.click(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbNext));
    expect(onBack).toHaveBeenCalledOnce();
    expect(onPrev).toHaveBeenCalledOnce();
    expect(onNext).toHaveBeenCalledOnce();
    expect(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbNext)).toHaveAccessibleName(
      "Next pinned (↓)",
    );
  });

  it("hides the position and arrows without a position", () => {
    render(<ZibbySessionBreadcrumb current="Task" onBack={() => undefined} />);
    expect(screen.queryByTestId(ZibbySessionPanelTestId.BreadcrumbPosition)).toBeNull();
    expect(screen.queryByTestId(ZibbySessionPanelTestId.BreadcrumbPrev)).toBeNull();
  });
});
