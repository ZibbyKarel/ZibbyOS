import { renderWithProviders as render, screen } from "../../../test/render";
import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { RunView } from "../../runs/run";
import { ChatProvider, useOptionalChat } from "../ChatContext";
import { ChatRunCard, ChatRunCardTestId } from "./ChatRunCard";

// The card reads the same unified aggregate the runs screen does; stub it so each
// test controls exactly what shape (agent/workflow) comes back.
const { workflowRunMock } = vi.hoisted(() => ({
  workflowRunMock: vi.fn((_runRef: string | null) => ({ data: undefined as RunView | undefined })),
}));
vi.mock("../../workflows", () => ({ useWorkflowRunQuery: workflowRunMock }));

function DetailProbe() {
  const chat = useOptionalChat();
  return <span data-testid="detail">{chat?.detail ? chat.detail.id : "none"}</span>;
}

const baseRun: RunView = {
  runId: "delivery_1",
  kind: "agent",
  owner: "writer",
  status: "running",
  pct: 50,
  title: "",
  prompt: "",
  project: "",
  startedAt: new Date().toISOString(),
  logBase: "agents",
};

describe("ChatRunCard (14.3)", () => {
  beforeEach(() => {
    workflowRunMock.mockReset();
  });

  it("shows a compact loading row while the run aggregate hasn't arrived yet", () => {
    workflowRunMock.mockReturnValue({ data: undefined });
    render(<ChatRunCard runRef="delivery_1" />);
    expect(screen.getByTestId(ChatRunCardTestId.Loading)).toBeInTheDocument();
    expect(screen.queryByTestId(ChatRunCardTestId.Header)).not.toBeInTheDocument();
  });

  it("is a small card: state badge, progress caption and the run link, no inline detail", () => {
    workflowRunMock.mockReturnValue({
      data: {
        ...baseRun,
        kind: "workflow",
        owner: "delivery",
        currentStage: "verify",
        stageRuns: [
          { phaseId: "build", runId: "delivery_1.build_1", attempt: 1, status: "done" },
          { phaseId: "verify", runId: "delivery_1.verify_1", attempt: 1, status: "running" },
        ],
      },
    });
    render(<ChatRunCard runRef="delivery_1" />);
    expect(screen.getByTestId(ChatRunCardTestId.Header)).toHaveTextContent("běží");
    expect(screen.getByTestId(ChatRunCardTestId.Header)).toHaveTextContent("verify · 1/2");
    expect(screen.getByTestId(ChatRunCardTestId.Link)).toHaveAttribute(
      "href",
      "/activity/runs/delivery_1",
    );
    expect(screen.queryByTestId(ChatRunCardTestId.Open)).not.toBeInTheDocument();
  });

  it("clicking the card opens the run in the side panel", async () => {
    workflowRunMock.mockReturnValue({ data: baseRun });
    const user = userEvent.setup();
    render(
      <ChatProvider>
        <ChatRunCard runRef="delivery_1" />
        <DetailProbe />
      </ChatProvider>,
    );
    expect(screen.getByTestId("detail")).toHaveTextContent("none");
    await user.click(screen.getByTestId(ChatRunCardTestId.Open));
    expect(screen.getByTestId("detail")).toHaveTextContent("delivery_1");
  });

  it("renders the routing target's identity chip in the header when one is given", () => {
    workflowRunMock.mockReturnValue({ data: baseRun });
    render(
      <ChatRunCard
        runRef="delivery_1"
        target={{ kind: "workflow", id: "delivery", name: "Delivery", glyph: "flow" }}
      />,
    );
    expect(screen.getByTestId(ChatRunCardTestId.Header)).toHaveTextContent("Delivery");
  });
});
