import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { DirectoryPickerField } from "./DirectoryPickerField";

const messages = { directoryPicker: { choose: "Vybrat složku…" } };

function renderField(onChange: (p: string) => void, value = "/old") {
  return render(
    <NextIntlClientProvider locale="cs" messages={messages}>
      <DirectoryPickerField data-testid="dir" label="Složka" onChange={onChange} value={value} />
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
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
});
