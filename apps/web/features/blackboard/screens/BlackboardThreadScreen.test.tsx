import type { BlackboardThread } from "@zibby/contracts";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "../../../test/render";
import { ActionErrorTestId } from "../components/ActionError";
import { record } from "../test-records";
import { BlackboardThreadScreen, BlackboardThreadTestId as Id } from "./BlackboardThreadScreen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const query = vi.hoisted(() => ({
  data: undefined as unknown,
  isPending: false,
  error: null as unknown,
  refetch: vi.fn(),
}));
vi.mock("../queries/useBlackboardThreadQuery", () => ({
  useBlackboardThreadQuery: () => query,
}));

const writes = vi.hoisted(() => {
  const make = () => ({ mutate: vi.fn(), isPending: false, error: null as unknown });
  return { reply: make(), resolve: make(), promote: make() };
});
vi.mock("../mutations/useReplyBlackboardMutation", () => ({
  useReplyBlackboardMutation: () => writes.reply,
}));
vi.mock("../mutations/useResolveBlackboardMutation", () => ({
  useResolveBlackboardMutation: () => writes.resolve,
}));
vi.mock("../mutations/usePromoteBlackboardMutation", () => ({
  usePromoteBlackboardMutation: () => writes.promote,
}));
vi.mock("../../runs/queries/useRunsQuery", () => ({
  useRunsQuery: () => ({ runs: [{ runId: "builder_1_99" }] }),
}));
vi.mock("../../projects/queries/useProjectsQuery", () => ({
  useProjectsQuery: () => ({ data: [] }),
}));

const thread: BlackboardThread = {
  root: record({ id: "q", type: "question", title: "Is X up?", status: "answered" }),
  replies: [
    record({
      id: "a1",
      threadId: "q",
      type: "answer",
      body: "first <script>",
      author: { kind: "operator" },
    }),
    record({
      id: "a2",
      threadId: "q",
      type: "answer",
      body: "second",
      author: { kind: "agent", runId: "gone_5", agentId: "tester" },
    }),
  ],
  reads: [
    {
      recordId: "q",
      runId: "tester_2",
      agentId: "tester",
      via: "board_read",
      at: new Date().toISOString(),
    },
  ],
};

const render = () => renderWithProviders(<BlackboardThreadScreen id="q" />);

describe("BlackboardThreadScreen", () => {
  beforeEach(() => {
    query.data = thread;
    query.isPending = false;
    query.error = null;
    for (const write of Object.values(writes)) {
      write.mutate.mockClear();
      write.error = null;
    }
  });

  it("shows the root, answers in order, the readers and the author's run", () => {
    render();
    const [root, first, second] = screen.getAllByTestId(Id.Record);
    expect(root).toHaveTextContent("Is X up?");
    expect(first).toHaveTextContent("first <script>");
    expect(first).toHaveTextContent("Operátor");
    expect(second).toHaveTextContent("second");
    expect(second).toHaveTextContent("Běh gone_5 už není v historii.");
    expect(screen.getByTestId(Id.RunLink)).toHaveAttribute("href", "/activity/runs/builder_1_99");
    expect(screen.getByTestId(Id.Read)).toHaveTextContent(
      "tester · úvodní záznam · čtení nástěnky",
    );
  });

  it("sends a reply, closes the thread and pins an answer", async () => {
    render();
    await userEvent.type(screen.getByRole("textbox", { name: "Tvoje odpověď" }), " ano ");
    await userEvent.click(screen.getByTestId(Id.Send));
    expect(writes.reply.mutate).toHaveBeenCalledWith(
      { params: { id: "q" }, body: { body: "ano" } },
      expect.anything(),
    );
    await userEvent.click(screen.getByTestId(Id.Resolve));
    expect(writes.resolve.mutate).toHaveBeenCalledWith({ params: { id: "q" } });
    await userEvent.click(screen.getAllByTestId(Id.Promote)[0]!);
    expect(writes.promote.mutate).toHaveBeenCalledWith({ params: { id: "a1" } });
  });

  it("shows a conflict with the server's reason", () => {
    writes.resolve.error = { status: 409, body: { message: "The record is expired." } };
    render();
    expect(screen.getByTestId(ActionErrorTestId.Root)).toHaveTextContent("The record is expired.");
  });

  it("asks for the operator token on 401", () => {
    writes.reply.error = { status: 401, body: { message: "no" } };
    render();
    expect(screen.getByTestId("operator-token-notice")).toBeInTheDocument();
  });

  it("offers no reply or close on a closed thread", () => {
    query.data = { ...thread, root: { ...thread.root, status: "resolved" } };
    render();
    expect(screen.queryByTestId(Id.Send)).not.toBeInTheDocument();
    expect(screen.queryByTestId(Id.Resolve)).not.toBeInTheDocument();
  });

  it("says when the thread does not exist", () => {
    query.data = undefined;
    query.error = { status: 404, body: { message: "x" } };
    render();
    expect(screen.getByTestId(Id.NotFound)).toBeInTheDocument();
  });
});
