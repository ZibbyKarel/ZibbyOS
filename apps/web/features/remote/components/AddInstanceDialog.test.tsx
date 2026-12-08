import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, renderWithProviders, screen } from "../../../test/render";
import type { DesktopAddInstanceResult } from "../../../state/desktopTarget";
import { AddInstanceDialog, AddInstanceDialogTestId } from "./AddInstanceDialog";

const add = vi.fn<(apiUrl: string, token: string) => Promise<DesktopAddInstanceResult>>();
const onClose = vi.fn();

async function submit() {
  await userEvent.type(
    screen.getByTestId(AddInstanceDialogTestId.Url),
    " https://home.ts.net:8443 ",
  );
  await userEvent.type(screen.getByTestId(AddInstanceDialogTestId.Token), "zby_inst_secret");
  await userEvent.click(screen.getByTestId(AddInstanceDialogTestId.Submit));
}

describe("AddInstanceDialog (todo-40)", () => {
  beforeEach(() => {
    add.mockReset();
    onClose.mockReset();
    (window as unknown as { zibbyDesktop: unknown }).zibbyDesktop = {
      instances: { list: vi.fn().mockResolvedValue([]), add, switchTo: vi.fn() },
    };
  });
  afterEach(() => {
    delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
  });

  it("shows the token error, keeps the dialog open and clears the token input", async () => {
    add.mockResolvedValue({ ok: false, error: "token" });
    renderWithProviders(<AddInstanceDialog open onClose={onClose} />);
    await submit();
    expect(add).toHaveBeenCalledWith("https://home.ts.net:8443", "zby_inst_secret");
    expect(await screen.findByText("Token k té instanci nesedí.")).toBeInTheDocument();
    expect(screen.getByTestId(AddInstanceDialogTestId.Token)).toHaveValue("");
    expect(screen.getByTestId(AddInstanceDialogTestId.Token)).toHaveAttribute("type", "password");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes once the instance is added", async () => {
    add.mockResolvedValue({ ok: true, instanceId: "home-1", name: "Home Mac" });
    renderWithProviders(<AddInstanceDialog open onClose={onClose} />);
    await submit();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.getByTestId(AddInstanceDialogTestId.Token)).toHaveValue("");
  });

  it("shows the generic error when the bridge call itself fails", async () => {
    add.mockRejectedValue(new Error("ipc"));
    renderWithProviders(<AddInstanceDialog open onClose={onClose} />);
    await submit();
    expect(await screen.findByText(/Akce se nepovedla/)).toBeInTheDocument();
  });

  it("submits as a form (Enter), with the footer button bound to it", async () => {
    add.mockResolvedValue({ ok: true, instanceId: "home-1", name: "Home Mac" });
    renderWithProviders(<AddInstanceDialog open onClose={onClose} />);
    await userEvent.type(
      screen.getByTestId(AddInstanceDialogTestId.Url),
      "https://home.ts.net:8443",
    );
    await userEvent.type(screen.getByTestId(AddInstanceDialogTestId.Token), "zby_inst_secret");
    const form = screen.getByTestId(AddInstanceDialogTestId.Form);
    const button = screen.getByTestId(AddInstanceDialogTestId.Submit);
    // user-event's Enter only looks for submit buttons inside <form>; browsers honour `form=`
    // (checked in the Playwright run), so assert the binding and submit the form directly.
    expect(button).toHaveAttribute("type", "submit");
    expect(button).toHaveAttribute("form", form.id);
    fireEvent.submit(form);
    await vi.waitFor(() =>
      expect(add).toHaveBeenCalledWith("https://home.ts.net:8443", "zby_inst_secret"),
    );
  });
});
