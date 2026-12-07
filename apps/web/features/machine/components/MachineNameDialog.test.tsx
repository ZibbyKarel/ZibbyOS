import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DialogTestId } from "@zibby/design-system";
import { renderWithProviders, screen } from "../../../test/render";
import { MachineNameDialog, MachineNameDialogTestId } from "./MachineNameDialog";

type Identity = { id: string; name: string | null; hostname: string } | undefined;
let mockIdentity: Identity;
const mutate = vi.fn();
let mockSuccess = false;
vi.mock("../queries", () => ({ useMachineIdentityQuery: () => ({ data: mockIdentity }) }));
vi.mock("../mutations", () => ({
  useUpdateMachineConfigMutation: () => ({ mutate, isPending: false, isSuccess: mockSuccess }),
}));

const ID = "3f2b8c1e-4d5a-4b6c-8e9f-0a1b2c3d4e5f";

describe("MachineNameDialog (todo-38)", () => {
  beforeEach(() => {
    mutate.mockReset();
    mockSuccess = false;
    mockIdentity = { id: ID, name: null, hostname: "Karels-MacBook-Pro" };
  });

  it("asks for a name prefilled with the hostname and cannot be dismissed", () => {
    renderWithProviders(<MachineNameDialog />);
    expect(screen.getByTestId(DialogTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(MachineNameDialogTestId.Input)).toHaveValue("Karels-MacBook-Pro");
    expect(screen.queryByTestId(DialogTestId.CloseButton)).not.toBeInTheDocument();
  });

  it("disables Save for an empty name", async () => {
    renderWithProviders(<MachineNameDialog />);
    await userEvent.clear(screen.getByTestId(MachineNameDialogTestId.Input));
    expect(screen.getByTestId(MachineNameDialogTestId.Save)).toBeDisabled();
    await userEvent.type(screen.getByTestId(MachineNameDialogTestId.Input), "   ");
    expect(screen.getByTestId(MachineNameDialogTestId.Save)).toBeDisabled();
  });

  it("saves the trimmed name", async () => {
    renderWithProviders(<MachineNameDialog />);
    const input = screen.getByTestId(MachineNameDialogTestId.Input);
    await userEvent.clear(input);
    await userEvent.type(input, " Kancelář ");
    await userEvent.click(screen.getByTestId(MachineNameDialogTestId.Save));
    expect(mutate).toHaveBeenCalledWith({ body: { name: "Kancelář" } });
  });

  it("keeps Save disabled after a successful save until the identity refetch closes it", () => {
    mockSuccess = true;
    renderWithProviders(<MachineNameDialog />);
    expect(screen.getByTestId(MachineNameDialogTestId.Save)).toBeDisabled();
  });

  it("caps a long hostname prefill at 64 characters", () => {
    mockIdentity = { id: ID, name: null, hostname: "h".repeat(80) };
    renderWithProviders(<MachineNameDialog />);
    expect(screen.getByTestId(MachineNameDialogTestId.Input)).toHaveValue("h".repeat(64));
  });

  it("renders nothing once named or before the identity loads", () => {
    mockIdentity = { id: ID, name: "Kancelář", hostname: "x" };
    const { unmount } = renderWithProviders(<MachineNameDialog />);
    expect(screen.queryByTestId(DialogTestId.Root)).not.toBeInTheDocument();
    unmount();
    mockIdentity = undefined;
    renderWithProviders(<MachineNameDialog />);
    expect(screen.queryByTestId(DialogTestId.Root)).not.toBeInTheDocument();
  });
});
