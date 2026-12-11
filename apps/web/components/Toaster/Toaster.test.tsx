import { renderWithProviders as render, screen } from "../../test/render";
import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { Toaster, ToasterTestId } from "./Toaster";
import cs from "../../i18n/messages/cs.json";
import { emitMutationError, toastBus } from "./toastBus";

const ERROR_CS = "Akce se nepovedla — změna se neuložila. Zkus to prosím znovu.";

describe("Toaster (43) — surfaces mutation errors", () => {
  it("renders the localized mutation error when the bus emits with no message", () => {
    render(<Toaster />);
    act(() => toastBus.emit());
    expect(screen.getByText(ERROR_CS)).toBeInTheDocument();
  });

  it("dismisses a toast when its close button is pressed", async () => {
    render(<Toaster />);
    act(() => toastBus.emit());
    expect(screen.getByText(ERROR_CS)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: cs.common.close }));
    expect(screen.queryByText(ERROR_CS)).not.toBeInTheDocument();
  });

  it("an error toast with a retry callback shows Retry; pressing it retries and dismisses", async () => {
    const retry = vi.fn();
    render(<Toaster />);
    act(() => toastBus.emit({ retry }));
    await userEvent.click(screen.getByRole("button", { name: cs.common.retry }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(ERROR_CS)).not.toBeInTheDocument();
  });

  it("is anchored bottom-centre", () => {
    render(<Toaster />);
    act(() => toastBus.emit());
    const root = screen.getByTestId(ToasterTestId.Root);
    expect(root.style.bottom).toBe("1rem");
    expect(root.style.left).toBe("50%");
    expect(root.style.top).toBe("");
  });

  it("errors are alerts, success toasts are status pills; at most three stay visible", () => {
    render(<Toaster />);
    act(() => toastBus.emit());
    expect(screen.getByRole("alert")).toHaveTextContent(ERROR_CS);
    act(() => toastBus.emit({ severity: "ok", message: "Saved" }));
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    act(() => {
      toastBus.emit({ message: "a" });
      toastBus.emit({ message: "b" });
    });
    expect(screen.queryByText(ERROR_CS)).not.toBeInTheDocument();
    expect(screen.getByText("b")).toBeInTheDocument();
  });

  it("an evicted toast does not come back when a newer one closes", async () => {
    render(<Toaster />);
    act(() => {
      for (const m of ["one", "two", "three", "four"]) toastBus.emit({ message: m });
    });
    expect(screen.queryByText("one")).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: cs.common.close })[0]!);
    expect(screen.queryByText("one")).not.toBeInTheDocument();
    expect(screen.queryByText("two")).not.toBeInTheDocument();
    expect(screen.getByText("four")).toBeInTheDocument();
  });

  it("a 401 mutation error shows the operator-token message, anything else the generic one", () => {
    render(<Toaster />);
    act(() => emitMutationError({ status: 401, body: { message: "no" } }));
    expect(screen.getByText(cs.approvals.operatorTokenMissing)).toBeInTheDocument();
    act(() => emitMutationError(new Error("boom")));
    expect(screen.getByText(ERROR_CS)).toBeInTheDocument();
  });

  it("a 5xx with a traceId links to that entry in the activity log; a 4xx does not", () => {
    render(<Toaster />);
    act(() => emitMutationError({ status: 400, body: { traceId: "t0" } }));
    expect(screen.queryByText(cs.activityLog.showInLog)).not.toBeInTheDocument();
    act(() => emitMutationError({ status: 500, body: { traceId: "t 1" } }));
    expect(screen.getByRole("link", { name: /t 1/ })).toHaveAttribute(
      "href",
      "/activity/log?error=t%201",
    );
    expect(screen.getByRole("link", { name: /t 1/ })).toHaveTextContent(cs.activityLog.showInLog);
  });
});
