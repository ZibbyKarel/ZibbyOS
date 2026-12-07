import { fireEvent, renderWithProviders as render, screen, waitFor } from "../../test/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LogoUploadTestId } from "@zibby/design-system";
import { LOGO_MAX_BYTES } from "@zibby/contracts";
import { toastBus } from "../Toaster/toastBus";
import { EditableEntityLogo } from "./EditableEntityLogo";

function pick(file: File) {
  fireEvent.change(screen.getByTestId(LogoUploadTestId.Input), { target: { files: [file] } });
}

describe("EditableEntityLogo", () => {
  const toasts: unknown[] = [];
  let unsubscribe = () => {};
  beforeEach(() => {
    toasts.length = 0;
    unsubscribe = toastBus.subscribe((t) => toasts.push(t));
  });
  afterEach(() => unsubscribe());

  it("a valid PNG reports a data URI", async () => {
    const onChange = vi.fn();
    render(
      <EditableEntityLogo onChange={onChange} radius="logo">
        <i data-testid="mark" />
      </EditableEntityLogo>,
    );
    expect(screen.getByTestId("mark")).toBeInTheDocument();
    expect(screen.getByTestId(LogoUploadTestId.Change)).toHaveAccessibleName("Upravit logo");
    expect(screen.getByTestId(LogoUploadTestId.Change)).toHaveTextContent("Upravit");
    pick(new File(["x"], "logo.png", { type: "image/png" }));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange.mock.calls[0]?.[0]).toMatch(/^data:image\/png/);
  });

  it("an oversize or wrong-type file toasts and does not report", () => {
    const onChange = vi.fn();
    render(
      <EditableEntityLogo onChange={onChange} radius="logo">
        <i />
      </EditableEntityLogo>,
    );
    pick(new File(["x"], "a.gif", { type: "image/gif" }));
    pick(new File([new Uint8Array(LOGO_MAX_BYTES + 1)], "big.png", { type: "image/png" }));
    expect(toasts).toHaveLength(2);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("remove reports null", () => {
    const onChange = vi.fn();
    render(
      <EditableEntityLogo onChange={onChange} radius="full" src="data:image/png;base64,AA">
        <i />
      </EditableEntityLogo>,
    );
    fireEvent.click(screen.getByTestId(LogoUploadTestId.Remove));
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
