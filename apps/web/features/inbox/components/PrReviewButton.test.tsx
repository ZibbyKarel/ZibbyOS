import type { InboxPr } from "@zibby/contracts";
import { DialogTestId, DropDownButtonTestId } from "@zibby/design-system";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen, within } from "../../../test/render";
import { PrReviewButton, PrReviewButtonTestId } from "./PrReviewButton";

const { submit, resolve } = vi.hoisted(() => ({ submit: vi.fn(), resolve: vi.fn() }));
vi.mock("../queries", () => ({
  useInboxPrThreadsQuery: () => ({
    data: ["a", "b", "c", "bad"].map((id) => ({ id, isResolved: false })),
  }),
}));
vi.mock("../mutations", () => ({
  useSubmitInboxPrReviewMutation: () => ({ mutate: submit, isPending: false }),
  useReplyInboxPrThreadMutation: () => ({ mutateAsync: resolve }),
}));

function pr(over: Partial<InboxPr>): InboxPr {
  return {
    source: "github",
    number: 5,
    title: "PR 5",
    url: "https://github.com/acme/api/pull/5",
    repo: "acme/api",
    author: "someone",
    createdAt: "2026-01-01T00:00:00.000Z",
    draft: false,
    ci: "passing",
    review: "none",
    mergeable: true,
    bucket: "to-review",
    blocker: "awaiting-review",
    section: "needs-your-review",
    projectId: "api",
    ...over,
  };
}

const root = () => screen.getByTestId(PrReviewButtonTestId.Root);
const openDialog = () => fireEvent.click(within(root()).getByTestId(DropDownButtonTestId.Primary));
const selectEvent = (event: string) => {
  fireEvent.click(within(root()).getByTestId(DropDownButtonTestId.Trigger));
  fireEvent.click(screen.getByTestId(`${DropDownButtonTestId.Item}-${event}`));
};
const type = (value: string) =>
  fireEvent.change(screen.getByTestId(PrReviewButtonTestId.Comment), { target: { value } });

afterEach(() => {
  submit.mockReset();
  resolve.mockReset();
});

const noDrafts = { drafts: {}, onDraftsChange: vi.fn() };

describe("PrReviewButton", () => {
  it("renders nothing on my own PR", () => {
    renderWithProviders(<PrReviewButton {...noDrafts} pr={pr({ bucket: "mine" })} />);
    expect(screen.queryByTestId(PrReviewButtonTestId.Root)).toBeNull();
  });

  it("approves without a comment", () => {
    renderWithProviders(<PrReviewButton {...noDrafts} pr={pr({})} />);
    openDialog();
    expect(screen.getByTestId(PrReviewButtonTestId.Dialog)).toBeTruthy();
    fireEvent.click(screen.getByTestId(PrReviewButtonTestId.Submit));
    expect(submit).toHaveBeenCalledWith(
      { params: { projectId: "api", number: 5 }, body: { event: "APPROVE", body: undefined } },
      expect.anything(),
    );
  });

  it("disables submit for comment without text", () => {
    renderWithProviders(<PrReviewButton {...noDrafts} pr={pr({})} />);
    selectEvent("COMMENT");
    openDialog();
    const btn = screen.getByTestId(PrReviewButtonTestId.Submit);
    expect(btn.hasAttribute("disabled")).toBe(true);
    type("   ");
    expect(btn.hasAttribute("disabled")).toBe(true);
    type("nit");
    expect(btn.hasAttribute("disabled")).toBe(false);
    fireEvent.click(btn);
    expect(submit).toHaveBeenCalledWith(
      { params: { projectId: "api", number: 5 }, body: { event: "COMMENT", body: "nit" } },
      expect.anything(),
    );
  });

  it("keeps the dialog open and shows the error", () => {
    submit.mockImplementation((_v, opts) =>
      opts.onError({ status: 422, body: { message: "Can not approve your own pull request" } }),
    );
    renderWithProviders(<PrReviewButton {...noDrafts} pr={pr({})} />);
    openDialog();
    fireEvent.click(screen.getByTestId(PrReviewButtonTestId.Submit));
    expect(screen.getByTestId(PrReviewButtonTestId.Dialog)).toBeTruthy();
    expect(screen.getByTestId(PrReviewButtonTestId.Error).textContent).toBe(
      "Can not approve your own pull request",
    );
  });

  it("shows the generic text on a non-422 error and clears it on retry", () => {
    submit.mockImplementationOnce((_v, opts) =>
      opts.onError({ status: 502, body: { message: "x" } }),
    );
    renderWithProviders(<PrReviewButton {...noDrafts} pr={pr({})} />);
    openDialog();
    fireEvent.click(screen.getByTestId(PrReviewButtonTestId.Submit));
    expect(screen.getByTestId(PrReviewButtonTestId.Error).textContent).toBe(
      "Review se nepodařilo odeslat.",
    );
    fireEvent.click(screen.getByTestId(PrReviewButtonTestId.Submit));
    expect(screen.queryByTestId(PrReviewButtonTestId.Error)).toBeNull();
  });

  it("resets to approve after submit", () => {
    submit.mockImplementation((_v, opts) => opts.onSuccess());
    renderWithProviders(<PrReviewButton {...noDrafts} pr={pr({})} />);
    selectEvent("REQUEST_CHANGES");
    openDialog();
    type("x");
    fireEvent.click(screen.getByTestId(PrReviewButtonTestId.Submit));
    expect(screen.queryByTestId(PrReviewButtonTestId.Dialog)).toBeNull();
    expect(within(root()).getByTestId(DropDownButtonTestId.Primary).textContent).toContain(
      "Schválit",
    );
    openDialog();
    expect((screen.getByTestId(PrReviewButtonTestId.Comment) as HTMLTextAreaElement).value).toBe(
      "",
    );
    expect(screen.getByTestId(DialogTestId.Title).textContent).toContain("Schválit");
  });

  it("approving resolves exactly the ticked threads and reports failures", async () => {
    submit.mockImplementation((_v, opts) => opts.onSuccess());
    resolve.mockImplementation(({ params }) =>
      params.threadId === "bad" ? Promise.reject(new Error("x")) : Promise.resolve(),
    );
    renderWithProviders(
      <PrReviewButton
        drafts={{
          a: { body: "", resolve: true },
          b: { body: "typed but not ticked", resolve: false },
          c: { body: "thanks", resolve: true },
          bad: { body: "", resolve: true },
        }}
        onDraftsChange={vi.fn()}
        pr={pr({})}
      />,
    );
    openDialog();
    fireEvent.click(screen.getByTestId(PrReviewButtonTestId.Submit));
    expect((await screen.findByTestId(PrReviewButtonTestId.ResolveError)).textContent).toContain(
      "1",
    );
    const call = (id: string) => ({
      params: { projectId: "api", number: 5, threadId: id },
      body: id === "c" ? { body: "thanks", resolve: true } : { resolve: true },
    });
    expect(resolve.mock.calls.map(([v]) => v)).toEqual([call("a"), call("c"), call("bad")]);
  });

  it("does not resolve threads when the review is not an approval or fails", () => {
    submit.mockImplementationOnce((_v, opts) =>
      opts.onError({ status: 502, body: { message: "x" } }),
    );
    const drafts = { a: { body: "", resolve: true } };
    renderWithProviders(<PrReviewButton drafts={drafts} onDraftsChange={vi.fn()} pr={pr({})} />);
    openDialog();
    fireEvent.click(screen.getByTestId(PrReviewButtonTestId.Submit));
    expect(resolve).not.toHaveBeenCalled();
  });
});
