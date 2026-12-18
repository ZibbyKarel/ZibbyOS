import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  ConfirmDeleteButtonTestId,
  ContactRowTestId,
  MenuButtonTestId,
  SheetTestId,
} from "@zibby/design-system";
import type { Company } from "@zibby/contracts";
import { fireEvent, renderWithProviders as render, screen } from "../../../test/render";
import { CompanyCapsPanelTestId } from "../components/CompanyCapsPanel";
import { EntityPickerSheetTestId } from "../../entity/components/EntityPickerSheet";
import { CompanyDetailScreen } from "./CompanyDetailScreen";

const company: Company = {
  id: "acme",
  name: "Acme",
  desc: "Klient",
  people: [{ name: "Jana", role: "PM", vip: true }],
};

const createMutate = vi.fn();
const updateMutate = vi.fn();
const deleteMutate = vi.fn();
const updateProjectMutate = vi.fn();
const replace = vi.fn();
const push = vi.fn();
let updatePending = false;

vi.mock("../queries", () => ({
  useCompanyQuery: () => ({ data: company, isPending: false, isError: false }),
  useCompaniesQuery: () => ({ data: [company, { id: "globex", name: "Globex" }] }),
}));

vi.mock("../mutations", () => ({
  useCreateCompanyMutation: () => ({ mutate: createMutate, isPending: false }),
  useUpdateCompanyMutation: () => ({
    mutate: updateMutate,
    mutateAsync: updateMutate,
    isPending: updatePending,
  }),
  useDeleteCompanyMutation: () => ({ mutate: deleteMutate, isPending: false }),
}));

let projects: { id: string; name: string; path: string; companyId?: string }[] = [];
vi.mock("../../projects", () => ({
  useProjectsQuery: () => ({ data: projects }),
  useBudgetQuery: () => ({ data: undefined }),
}));

vi.mock("../../runs", () => ({ useRunsQuery: () => ({ runs: [] }) }));
let teams: { id: string; name: string; companyId?: string }[] = [];
vi.mock("../../teams/queries", () => ({ useTeamsQuery: () => ({ data: teams }) }));
vi.mock("../../integrations", () => ({ useIntegrationsQuery: () => ({ data: [] }) }));

vi.mock("../../projects/mutations", () => ({
  useUpdateProjectMutation: () => ({ mutate: updateProjectMutate, isPending: false }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  createMutate.mockReset();
  updateMutate.mockReset();
  deleteMutate.mockReset();
  updateProjectMutate.mockReset();
  replace.mockReset();
  push.mockReset();
  projects = [];
  teams = [];
  updatePending = false;
});

describe("CompanyDetailScreen (ZB-06)", () => {
  it("renders the company name and its contacts as ContactRows", () => {
    render(<CompanyDetailScreen companyId="acme" />);
    expect(screen.getAllByText("Acme").length).toBeGreaterThan(0);
    expect(screen.getByTestId(ContactRowTestId.Name)).toHaveTextContent("Jana");
  });

  it("renames the company in place (no edit button, no edit form)", async () => {
    render(<CompanyDetailScreen companyId="acme" />);
    expect(screen.queryByTestId("entity-edit")).not.toBeInTheDocument();
    expect(screen.queryByTestId("save-basics")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("company-name"));
    const input = screen.getByTestId("company-name-input");
    await userEvent.clear(input);
    await userEvent.type(input, "New{Enter}");
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate).toHaveBeenCalledWith({ params: { id: "acme" }, body: { name: "New" } });
  });

  it("saves the description on blur", async () => {
    render(<CompanyDetailScreen companyId="acme" />);
    await userEvent.click(screen.getByTestId("company-desc"));
    const input = screen.getByTestId("company-desc-input");
    await userEvent.clear(input);
    await userEvent.type(input, "Freight");
    fireEvent.blur(input);
    expect(updateMutate).toHaveBeenCalledWith({
      params: { id: "acme" },
      body: { desc: "Freight" },
    });
  });

  it("links an unowned project from the + menu in one click", async () => {
    projects = [{ id: "free", name: "Free Project", path: "~/p/free" }];
    render(<CompanyDetailScreen companyId="acme" />);
    await userEvent.click(screen.getByTestId(MenuButtonTestId.Trigger));
    await userEvent.click(screen.getByText("Free Project"));
    expect(updateProjectMutate).toHaveBeenCalledWith({
      params: { id: "free" },
      body: { companyId: "acme" },
    });
  });

  it("moving a project owned by another company asks first", async () => {
    projects = [{ id: "other", name: "Other Project", path: "~/p/other", companyId: "globex" }];
    render(<CompanyDetailScreen companyId="acme" />);
    await userEvent.click(screen.getByTestId(MenuButtonTestId.Trigger));
    expect(screen.getByTestId(`${MenuButtonTestId.Description}-other`)).toHaveTextContent("Globex");
    await userEvent.click(screen.getByText("Other Project"));
    expect(updateProjectMutate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Přesunout" }));
    expect(updateProjectMutate).toHaveBeenCalledWith({
      params: { id: "other" },
      body: { companyId: "acme" },
    });
  });

  it("locks the cap cells while a company update is pending", () => {
    updatePending = true;
    render(<CompanyDetailScreen companyId="acme" />);
    expect(screen.getByTestId(`${CompanyCapsPanelTestId.Cap}-daily-runs`)).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("lists projects whose companyId matches this company, navigating on row click", async () => {
    projects = [
      { id: "linked", name: "Linked Co Project", path: "~/p/linked", companyId: "acme" },
      { id: "other", name: "Other Project", path: "~/p/other", companyId: "globex" },
    ];
    render(<CompanyDetailScreen companyId="acme" />);
    expect(screen.getByText("Linked Co Project")).toBeInTheDocument();
    expect(screen.queryByText("Other Project")).not.toBeInTheDocument();

    await userEvent.click(screen.getByText("Linked Co Project"));
    expect(push).toHaveBeenCalledWith("/projects/linked");
  });

  it("removes a contact via the ContactRow remove action", async () => {
    render(<CompanyDetailScreen companyId="acme" />);
    await userEvent.click(screen.getByTestId(ContactRowTestId.Remove));
    expect(updateMutate).toHaveBeenCalledWith(
      { params: { id: "acme" }, body: { people: [] } },
      expect.any(Object),
    );
  });

  it("deletes via the two-click ConfirmDeleteButton and redirects to the list", async () => {
    render(<CompanyDetailScreen companyId="acme" />);
    const del = screen.getByTestId(ConfirmDeleteButtonTestId.Root);
    await userEvent.click(del);
    await userEvent.click(del);
    expect(deleteMutate).toHaveBeenCalledWith(
      { params: { id: "acme" } },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it("links to the runs table filtered to the company (todo-14)", async () => {
    render(<CompanyDetailScreen companyId="acme" />);
    await userEvent.click(screen.getByText("Všechny úkoly této firmy →"));
    expect(push).toHaveBeenCalledWith("/activity/runs?company=acme");
  });

  describe("new company mode", () => {
    it("shows only the basics panel — no contacts/projects panels until saved", () => {
      render(<CompanyDetailScreen />);
      expect(screen.getByTestId("save-basics")).toBeInTheDocument();
      expect(screen.queryByTestId(ContactRowTestId.Root)).not.toBeInTheDocument();
    });

    it("creates the company and redirects to its detail page", async () => {
      render(<CompanyDetailScreen />);
      const nameField = screen.getByPlaceholderText("Acme s.r.o.");
      await userEvent.type(nameField, "Alpha");
      await userEvent.click(screen.getByTestId("save-basics"));
      expect(createMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({ id: "alpha", name: "Alpha" }),
        }),
        expect.objectContaining({ onSuccess: expect.any(Function) }),
      );
    });
  });

  it("the teams and projects ribbon pills open a picker sheet with links", async () => {
    teams = [
      { id: "t1", name: "Alpha", companyId: "acme" },
      { id: "t2", name: "Beta", companyId: "acme" },
    ];
    projects = [{ id: "p1", name: "Proj One", path: "~/p", companyId: "acme" }];
    render(<CompanyDetailScreen companyId="acme" />);
    await userEvent.click(screen.getByRole("button", { name: /2 týmy$/ }));
    expect(screen.getByText("Vyber tým")).toBeInTheDocument();
    expect(screen.getAllByTestId(EntityPickerSheetTestId.Item)[0]).toHaveAttribute(
      "href",
      "/teams/t1",
    );
    expect(screen.getAllByTestId(EntityPickerSheetTestId.Item)).toHaveLength(2);
    await userEvent.click(screen.getByTestId(SheetTestId.CloseButton));
    await userEvent.click(screen.getByRole("button", { name: /1 projekt$/ }));
    expect(screen.getByText("Vyber projekt")).toBeInTheDocument();
    expect(screen.getAllByTestId(EntityPickerSheetTestId.Item)[0]).toHaveAttribute(
      "href",
      "/projects/p1",
    );
  });

  it("a ribbon pill with zero teams is not a button", () => {
    render(<CompanyDetailScreen companyId="acme" />);
    expect(screen.queryByRole("button", { name: /0 týmů$/ })).not.toBeInTheDocument();
  });
});
