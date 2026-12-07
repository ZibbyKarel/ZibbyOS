import { renderWithProviders as render, screen, within } from "../../../test/render";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Team } from "@zibby/contracts";
import { ListToolbarTestId } from "@zibby/design-system";
import { TeamsListScreen } from "./TeamsListScreen";

const push = vi.fn();
const replace = vi.fn();
let search = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
  usePathname: () => "/x",
  useSearchParams: () => new URLSearchParams(search),
}));
beforeEach(() => {
  search = "";
  replace.mockClear();
});

const TEAMS: Team[] = [{ id: "platform", name: "Platform", desc: "Core infra" }];

const { hooks } = vi.hoisted(() => ({
  hooks: {
    teams: { data: [] as Team[], isPending: false, isError: false, refetch: vi.fn() },
  },
}));

vi.mock("../queries", () => ({
  useTeamsQuery: () => hooks.teams,
}));
vi.mock("../../companies/queries", () => ({
  useCompaniesQuery: () => ({ data: [{ id: "zc", name: "ZibbyCorp" }] }),
}));

describe("TeamsListScreen (ZB-06)", () => {
  beforeEach(() => {
    push.mockClear();
    hooks.teams = { data: TEAMS, isPending: false, isError: false, refetch: vi.fn() };
  });

  it("renders a card per team", () => {
    render(<TeamsListScreen />);
    expect(screen.getByText("Platform")).toBeInTheDocument();
  });

  it("a card click navigates to the /teams detail route", async () => {
    render(<TeamsListScreen />);
    await userEvent.click(screen.getByRole("button", { name: "Otevřít Platform" }));
    expect(push).toHaveBeenCalledWith("/teams/platform");
  });

  it("the header add action navigates to /teams/new", async () => {
    render(<TeamsListScreen />);
    await userEvent.click(screen.getByRole("button", { name: "Nový tým" }));
    expect(push).toHaveBeenCalledWith("/teams/new");
  });

  it("renders the filter toolbar when teams exist", () => {
    render(<TeamsListScreen />);
    expect(screen.getAllByTestId(ListToolbarTestId.Chip).length).toBeGreaterThan(0);
  });

  it("shows the empty state when there are no teams", () => {
    hooks.teams = { data: [], isPending: false, isError: false, refetch: vi.fn() };
    render(<TeamsListScreen />);
    expect(screen.getByText("Zatím žádné týmy")).toBeInTheDocument();
  });
});

describe("URL-persisted filters (todo-20)", () => {
  it("pre-fills the search box from ?q=", () => {
    search = "q=zzz";
    hooks.teams = { data: TEAMS, isPending: false, isError: false, refetch: vi.fn() };
    render(<TeamsListScreen />);
    expect(within(screen.getByTestId(ListToolbarTestId.Search)).getByRole("textbox")).toHaveValue(
      "zzz",
    );
  });
});
