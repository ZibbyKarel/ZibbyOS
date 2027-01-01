import userEvent from "@testing-library/user-event";
import { fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Agent, PhaseLoop } from "@zibby/contracts";
import { renderWithProviders as render, screen } from "../../../../test/render";
import { LoopFields } from "./LoopFields";
import { Palette, PaletteTestId } from "./Palette";
import { InspectorTestId } from "./Inspector";

const AGENTS: Agent[] = [
  { id: "writer", name: "Writer", glyph: "edit", instructions: "write" },
  { id: "tester", name: "Tester", glyph: "flask", instructions: "test" },
];

describe("Palette", () => {
  const setup = (onAdd = vi.fn()) => {
    render(
      <Palette
        open
        agents={AGENTS}
        onAdd={onAdd}
        onCancelInsert={vi.fn()}
        onOpenChange={vi.fn()}
      />,
    );
    return onAdd;
  };

  it("lists the agents and filters them by the search text", async () => {
    setup();
    expect(screen.getByTestId(`${PaletteTestId.Agent}-writer`)).toBeInTheDocument();
    await userEvent.type(screen.getByTestId(PaletteTestId.Search), "test");
    expect(screen.queryByTestId(`${PaletteTestId.Agent}-writer`)).toBeNull();
    expect(screen.getByTestId(`${PaletteTestId.Agent}-tester`)).toBeInTheDocument();
  });

  it("clicking an agent adds it", async () => {
    const onAdd = setup();
    await userEvent.click(screen.getByTestId(`${PaletteTestId.Agent}-writer`));
    expect(onAdd).toHaveBeenCalledWith({ kind: "agent", id: "writer" });
  });

  it("the tool step adds a tool phase", async () => {
    const onAdd = setup();
    await userEvent.click(screen.getByTestId(PaletteTestId.Tool));
    expect(onAdd).toHaveBeenCalledWith({ kind: "step", type: "tool" });
  });
});

describe("LoopFields", () => {
  const LOOP: PhaseLoop = { to: "a", maxRetries: 2, escalate: false, then: "park" };
  const setup = (loop = LOOP) => {
    const onChange = vi.fn();
    const onRemove = vi.fn();
    render(
      <LoopFields
        loop={loop}
        onChange={onChange}
        onRemove={onRemove}
        retryTargets={[{ id: "a", label: "A" }]}
        thenTargets={[{ id: "a", label: "A" }]}
      />,
    );
    return { onChange, onRemove };
  };

  it("shows one ladder rung per retry (attempts 2..n+1)", () => {
    setup();
    expect(screen.getByTestId("loop-rung-1")).toBeInTheDocument();
    expect(screen.getByTestId("loop-rung-2")).toBeInTheDocument();
    expect(screen.queryByTestId("loop-rung-3")).toBeNull();
  });

  it("the retries stepper changes maxRetries", async () => {
    const { onChange } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Více opakování" }));
    expect(onChange).toHaveBeenCalledWith({ ...LOOP, maxRetries: 3 });
  });
});

describe("LoopFields continue checkbox", () => {
  const label = /pokračovat \(dost dobré stačí\)/;
  it("checking it sets then: continue; unchecking restores park", async () => {
    const onChange = vi.fn();
    const base: PhaseLoop = { to: "a", maxRetries: 2, escalate: false, then: "park" };
    const props = {
      onChange,
      onRemove: vi.fn(),
      retryTargets: [{ id: "a", label: "A" }],
      thenTargets: [{ id: "a", label: "A" }],
    };
    const { unmount } = render(<LoopFields {...props} loop={base} />);
    await userEvent.click(screen.getByLabelText(label));
    expect(onChange).toHaveBeenCalledWith({ ...base, then: "continue" });
    unmount();
    render(<LoopFields {...props} loop={{ ...base, then: "continue" }} />);
    await userEvent.click(screen.getByLabelText(label));
    expect(onChange).toHaveBeenLastCalledWith({ ...base, then: "park" });
  });
});

describe("Inspector resize handle", () => {
  it("is a separator carrying the width bounds", async () => {
    const { Inspector } = await import("./Inspector");
    const onWidthChange = vi.fn();
    render(
      <Inspector
        editing
        agents={AGENTS}
        departments={[]}
        draft={{
          name: "W",
          desc: "",
          department: "",
          complexity: "standard",
          maxCostUsd: null,
          warnAtPct: 70,
          project: "",
          requiresWeb: false,
          advisor: undefined,
          instructions: "",
          outputs: [],
        }}
        graph={{ nodes: [], flow: [], rework: [] }}
        onClose={vi.fn()}
        onDraftChange={vi.fn()}
        onWidthChange={onWidthChange}
        problems={[]}
        selectedId={null}
        setGraph={vi.fn()}
        width={360}
        workflow={{
          id: "w",
          name: "W",
          lastRun: "",
          lastState: "done",
          desc: "",
          file: "f",
          outputs: [],
          phases: [],
        }}
        workflows={[]}
      />,
    );
    const sep = screen.getByTestId(InspectorTestId.Resize);
    expect(sep).toHaveAttribute("role", "separator");
    fireEvent.keyDown(sep, { key: "ArrowLeft" });
    expect(onWidthChange).toHaveBeenCalledWith(384);
    expect(screen.getByTestId(InspectorTestId.Settings)).toBeInTheDocument();
  });
});

describe("Inspector parallel branches", () => {
  it("lists each branch by what it runs (workflow name, agent, tool)", async () => {
    const { Inspector } = await import("./Inspector");
    render(
      <Inspector
        editing
        agents={AGENTS}
        departments={[]}
        draft={{
          name: "W",
          desc: "",
          department: "",
          complexity: "standard",
          maxCostUsd: null,
          warnAtPct: 70,
          project: "",
          requiresWeb: false,
          advisor: undefined,
          instructions: "",
          outputs: [],
        }}
        graph={{
          nodes: [
            {
              id: "par",
              type: "parallel",
              agent: "",
              produces: "joined.md",
              commands: "",
              model: "sonnet",
              thinking: "medium",
              x: 0,
              y: 0,
              branches: [
                { id: "rev", type: "agent", agent: "reviewer" },
                { id: "lint", type: "tool", commands: ["pnpm lint"] },
                { id: "kdp", workflow: "kdp-publish" },
              ],
            },
          ],
          flow: [],
          rework: [],
        }}
        onClose={vi.fn()}
        onDraftChange={vi.fn()}
        onWidthChange={vi.fn()}
        problems={[]}
        selectedId="par"
        setGraph={vi.fn()}
        width={360}
        workflow={{
          id: "w",
          name: "W",
          lastRun: "",
          lastState: "done",
          desc: "",
          file: "f",
          outputs: [],
          phases: [],
        }}
        workflows={[
          {
            id: "kdp-publish",
            name: "KDP publish",
            lastRun: "",
            lastState: "done",
            desc: "",
            file: "k",
            outputs: [],
            phases: [],
          },
        ]}
      />,
    );
    expect(screen.getByText("rev → reviewer")).toBeInTheDocument();
    expect(screen.getByText("lint → Nástroj")).toBeInTheDocument();
    expect(screen.getByText("kdp → KDP publish")).toBeInTheDocument();
    expect(screen.queryByText(/undefined/)).toBeNull();
  });
});
