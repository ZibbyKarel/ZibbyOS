import { IconTestId, ServiceRowTestId } from "@zibby/design-system";
import { fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen } from "../../../test/render";
import type { BridgeWidget } from "../grid/layout";
import { ConnectedServicesListTestId as ConnectedServicesWidgetTestId } from "../../connected-services/components/ConnectedServicesList";
import {
  ConnectedServiceDeleteDialog,
  ConnectedServiceDeleteDialogTestId,
} from "../../connected-services/components/ConnectedServiceDeleteDialog";
import { ConnectedServiceDialogTestId } from "../../connected-services/components/ConnectedServiceDialog";
import { ConnectedServicesWidget } from "./ConnectedServicesWidget";
import type { BridgeWidgetProps } from "./registry";

const connect = vi.hoisted(() => vi.fn());
const del = vi.hoisted(() => vi.fn());
const claudeInUse = vi.hoisted(() => ({ value: false }));
vi.mock("../../connected-services/queries", () => ({
  useConnectedServicesQuery: () => ({
    isPending: false,
    isError: false,
    data: [
      {
        id: "claude",
        name: "Claude",
        landingUrl: "https://claude.ai",
        loginUrl: "https://claude.ai/login",
        iconUrl: "https://claude.ai/icon.png",
        profile: "claude",
        status: "connected",
        ...(claudeInUse.value ? { profileInUse: true } : {}),
      },
      {
        id: "figma",
        name: "Figma",
        landingUrl: "https://figma.com",
        loginUrl: "https://figma.com/login",
        profile: "figma",
        status: "disconnected",
      },
    ],
  }),
}));
vi.mock("../../connected-services/mutations", () => ({
  useConnectServiceMutation: () => ({ mutate: connect, isPending: false }),
  useCreateConnectedServiceMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateConnectedServiceMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteConnectedServiceMutation: () => ({ mutate: del, isPending: false }),
}));

const widget: BridgeWidget = { id: "w-c", type: "connectedServices", x: 0, y: 0, w: 4, h: 6 };
const onCountChange = vi.fn();
const props: BridgeWidgetProps = {
  widget,
  adding: false,
  onEmptyChange: vi.fn(),
  onCountChange,
  selection: null,
  onOpen: vi.fn(),
  epicClosed: {},
  onEpicToggle: vi.fn(),
};

describe("ConnectedServicesWidget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    claudeInUse.value = false;
  });

  it("says when a Chrome window holds the service's profile", () => {
    claudeInUse.value = true;
    renderWithProviders(<ConnectedServicesWidget {...props} />);
    expect(screen.getAllByTestId(ConnectedServicesWidgetTestId.Status)[0]?.textContent).toContain(
      "Profil je otevřený",
    );
  });

  it("renders a row per service with its status and reports the disconnected count as you", () => {
    renderWithProviders(<ConnectedServicesWidget {...props} />);
    expect(screen.getAllByTestId(ServiceRowTestId.Name).map((r) => r.textContent)).toEqual([
      "Claude",
      "Figma",
    ]);
    // a health strip with one segment per service, named for assistive tech
    expect(screen.getByTestId(ServiceRowTestId.Health)).toHaveAccessibleName(
      "1 připojeno, 1 odpojeno",
    );
    expect(screen.getAllByTestId(ServiceRowTestId.HealthSegment).map((r) => r.dataset.ok)).toEqual([
      "true",
      "false",
    ]);
    // status line: a visible word, never colour alone
    expect(
      screen.getAllByTestId(ConnectedServicesWidgetTestId.Status).map((r) => r.textContent),
    ).toEqual(["Připojeno", "Odpojeno"]);
    expect(onCountChange).toHaveBeenLastCalledWith(expect.objectContaining({ count: 2, you: 1 }));
  });

  it("has no Connect button; clicking a disconnected row calls the mutation with its id", () => {
    renderWithProviders(<ConnectedServicesWidget {...props} />);
    expect(screen.queryByTestId(ConnectedServicesWidgetTestId.Connect)).toBeNull();
    fireEvent.click(screen.getAllByTestId(ServiceRowTestId.Open)[1]!);
    expect(connect).toHaveBeenCalledWith({ params: { id: "figma" } });
  });

  it("a connected row opens the service via connect (its own profile), not a browser tab", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderWithProviders(<ConnectedServicesWidget {...props} />);
    fireEvent.click(screen.getAllByTestId(ServiceRowTestId.Open)[0]!);
    expect(open).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledWith({ params: { id: "claude" } });
  });

  it("shows the icon URL or the favicon, and the plug when the image fails", () => {
    renderWithProviders(<ConnectedServicesWidget {...props} />);
    const icons = screen.getAllByTestId(ConnectedServicesWidgetTestId.Icon);
    expect(icons.map((i) => i.getAttribute("src"))).toEqual([
      "https://claude.ai/icon.png",
      "https://figma.com/favicon.ico",
    ]);
    expect(screen.queryByTestId(ConnectedServicesWidgetTestId.Edit)).toBeNull();
    fireEvent.error(icons[1]!);
    expect(screen.getAllByTestId(ConnectedServicesWidgetTestId.Icon)).toHaveLength(1);
    expect(screen.getAllByTestId(IconTestId.Root).some((i) => i.dataset.icon === "plug")).toBe(
      true,
    );
  });

  it("the header add mode (`adding`) shows the shared add-service dialog; closing ends it", () => {
    const onAddingChange = vi.fn();
    const { rerender } = renderWithProviders(<ConnectedServicesWidget {...props} />);
    expect(screen.queryByTestId(ConnectedServiceDialogTestId.Name)).toBeNull();
    rerender(<ConnectedServicesWidget {...props} adding onAddingChange={onAddingChange} />);
    expect(screen.getByTestId(ConnectedServiceDialogTestId.Name)).toBeTruthy();
    expect(screen.getByTestId(ConnectedServiceDialogTestId.AuthCookies)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /zrušit|cancel/i }));
    expect(onAddingChange).toHaveBeenCalledWith(false);
  });

  it("delete asks for confirmation and says the profile stays", () => {
    renderWithProviders(
      <ConnectedServiceDeleteDialog
        onClose={vi.fn()}
        service={{
          id: "figma",
          name: "Figma",
          landingUrl: "https://figma.com",
          loginUrl: "https://figma.com/login",
          profile: "figma",
          authCookies: [],
          status: "disconnected",
        }}
      />,
    );
    expect(screen.getByRole("dialog").textContent).toContain("figma");
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(ConnectedServiceDeleteDialogTestId.Confirm));
    expect(del.mock.calls[0]?.[0]).toEqual({ params: { id: "figma" } });
  });
});
