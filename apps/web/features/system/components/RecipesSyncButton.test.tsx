import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecipesSyncResult } from "@zibby/contracts";
import { renderWithProviders as render, screen } from "../../../test/render";
import { toastBus } from "../../../components/Toaster/toastBus";
import { RecipesSyncButton, RecipesSyncButtonTestId } from "./RecipesSyncButton";

const mutate = vi.fn();
let pending = false;
vi.mock("../mutations/useSyncRecipesMutation", () => ({
  useSyncRecipesMutation: () => ({ mutate, isPending: pending }),
}));

/** Click, then resolve the in-flight mutation with `body` (what the real onSuccess option receives). */
async function clickAndResolve(body: Readonly<RecipesSyncResult>) {
  mutate.mockImplementation(
    (_vars, opts: { onSuccess: (r: { body: RecipesSyncResult }) => void }) =>
      opts.onSuccess({ body }),
  );
  await userEvent.click(screen.getByTestId(RecipesSyncButtonTestId.Button));
}

describe("RecipesSyncButton", () => {
  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => {
    mutate.mockReset();
    pending = false;
  });

  it("posts an empty body", async () => {
    render(<RecipesSyncButton />);
    await userEvent.click(screen.getByTestId(RecipesSyncButtonTestId.Button));
    expect(mutate).toHaveBeenCalledWith({ body: {} }, expect.anything());
    expect(screen.getByTestId(RecipesSyncButtonTestId.Button)).toHaveTextContent("Synchronizovat");
  });

  it.each([
    [{ status: "updated" }, "ok", "Recepty aktualizovány"],
    [{ status: "up-to-date" }, "ok", "Už aktuální"],
    [{ status: "cloned" }, "ok", "Recepty naklonovány — restartujte ZibbyOS"],
    [{ status: "skipped", reason: "dirty" }, "error", "Nelze synchronizovat: dirty"],
    [{ status: "pushed" }, "ok", "Recepty uloženy a odeslány"],
    [
      { status: "blocked", problems: ["a: bad", "b: bad"] as string[] },
      "error",
      "Neodesláno, je potřeba oprava: a: bad; b: bad",
    ],
    [{ status: "conflict", reason: "x" }, "error", "Konflikt v repozitáři receptů: x"],
    [{ status: "failed" }, "error", "Nelze synchronizovat: failed"],
  ] as const)("%j toasts %s: %s", async (body, severity, message) => {
    const emit = vi.spyOn(toastBus, "emit");
    render(<RecipesSyncButton />);
    await clickAndResolve(body);
    expect(emit).toHaveBeenCalledWith({ severity, message });
  });

  it("is disabled while pending", () => {
    pending = true;
    render(<RecipesSyncButton />);
    expect(screen.getByTestId(RecipesSyncButtonTestId.Button)).toBeDisabled();
  });
});
