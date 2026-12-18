import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { DirectoryPickerField } from "./DirectoryPickerField";

const target = vi.hoisted(() => ({ remote: false }));
vi.mock("../../../state/desktopTarget", () => ({ isRemoteMode: () => target.remote }));

const messages = { directoryPicker: { choose: "Vybrat složku…", clear: "Vymazat" } };

function renderField(onChange: (p: string) => void, value = "/old", clearable = false) {
  return render(
    <NextIntlClientProvider locale="cs" messages={messages}>
      <DirectoryPickerField
        clearable={clearable}
        data-testid="dir"
        label="Složka"
        onChange={onChange}
        value={value}
      />
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  target.remote = false;
  delete (window as unknown as { zibbyDesktop?: unknown }).zibbyDesktop;
});

describe("DirectoryPickerField", () => {
  it("opens the native dialog at the current value and reports the chosen path", async () => {
    const pickDirectory = vi.fn().mockResolvedValue("/new");
    (window as unknown as { zibbyDesktop: unknown }).zibbyDesktop = { pickDirectory };
    const onChange = vi.fn();
    renderField(onChange);
    await userEvent.click(await screen.findByTestId("dir-pick"));
    expect(pickDirectory).toHaveBeenCalledWith("/old");
    expect(onChange).toHaveBeenCalledWith("/new");
    expect(screen.getByTestId("dir")).toHaveProperty("readOnly", true);
  });

  it("keeps the value when the dialog is cancelled", async () => {
    (window as unknown as { zibbyDesktop: unknown }).zibbyDesktop = {
      pickDirectory: vi.fn().mockResolvedValue(null),
    };
    const onChange = vi.fn();
    renderField(onChange);
    await userEvent.click(await screen.findByTestId("dir-pick"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("falls back to an editable text input without the bridge", async () => {
    const onChange = vi.fn();
    renderField(onChange, "");
    await waitFor(() => expect(screen.queryByTestId("dir-pick")).toBeNull());
    await userEvent.type(screen.getByTestId("dir"), "a");
    expect(onChange).toHaveBeenCalledWith("a");
  });

  it("stays a text input in remote mode even with the bridge present", async () => {
    target.remote = true;
    (window as unknown as { zibbyDesktop: unknown }).zibbyDesktop = { pickDirectory: vi.fn() };
    const onChange = vi.fn();
    renderField(onChange, "");
    await waitFor(() => expect(screen.queryByTestId("dir-pick")).toBeNull());
    expect(screen.getByTestId("dir")).toHaveProperty("readOnly", false);
    await userEvent.type(screen.getByTestId("dir"), "a");
    expect(onChange).toHaveBeenCalledWith("a");
  });

  it("clears a picked folder back to empty when clearable", async () => {
    (window as unknown as { zibbyDesktop: unknown }).zibbyDesktop = { pickDirectory: vi.fn() };
    const onChange = vi.fn();
    const { unmount } = renderField(onChange, "/old", true);
    await userEvent.click(await screen.findByTestId("dir-clear"));
    expect(onChange).toHaveBeenCalledWith("");
    unmount();
    renderField(onChange, "", true);
    await screen.findByTestId("dir-pick");
    expect(screen.queryByTestId("dir-clear")).toBeNull();
  });
});
