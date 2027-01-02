import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { Project, ProjectLocalState, ProjectProfile } from "@zibby/contracts";
import { ConnectionTileTestId, TabsTestId } from "@zibby/design-system";
import { renderWithProviders as render, screen } from "../../../test/render";
import { ProjectDetailScreen } from "./ProjectDetailScreen";
import { ProjectHealthPanelTestId } from "../components/ProjectHealthPanel";
import { ProjectIntegrationsPanelTestId } from "../components/ProjectIntegrationsPanel";

const project: Project = {
  id: "media-vault",
  name: "media-vault",
  path: "~/Projects/media-vault",
};

let projectOverride: Partial<Project> = {};

const profile: ProjectProfile = {
  identity: { people: [{ name: "Jana", role: "PM", vip: true }] },
};

const updateMutate = vi.fn();
const createProjectMutate = vi.fn();
const updateProjectMutate = vi.fn();
const deleteProjectMutate = vi.fn();
const setSecretsMutate = vi.fn();
const deleteSecretsMutate = vi.fn();
const cloneProjectMutate = vi.fn();
const replace = vi.fn();
const push = vi.fn();

let localState: ProjectLocalState | undefined = {
  present: true,
  isGitRepo: true,
  resolvedPath: project.path ?? null,
  source: "path",
  cloneRoot: "/Users/karel/zibby-clones",
};

vi.mock("../queries", () => ({
  useProjectQuery: () => ({
    data: { ...project, ...projectOverride },
    isPending: false,
    isError: false,
  }),
  useProjectProfileQuery: () => ({ data: profile }),
  useProjectLocalStateQuery: () => ({ data: localState }),
  useProjectCategoriesQuery: () => ({ data: [{ name: "Dev", glyph: "code" }] }),
  useProjectIntegrationActivityQuery: () => ({ data: [] }),
  useCiStatusQuery: () => ({ data: [] }),
  useProjectTaskStats: () => ({ total: 0, groups: [] }),
  useResolvedProjectQuery: () => ({
    data: {
      people: [],
      companyId: "acme",
      companyName: "Acme",
      integrations: [
        {
          id: "team-slack",
          kind: "slack",
          companyId: "acme",
          name: "Team Slack",
          enabled: true,
          config: { kind: "slack", channels: [] },
          status: "connected",
          hasCredentials: true,
        },
      ],
    },
  }),
  useProjectPrsQuery: () => ({ data: [] }),
  useProjectsQuery: () => ({ data: [] }),
  useBudgetQuery: () => ({ data: undefined }),
}));

vi.mock("../../runs", () => ({ useRunsQuery: () => ({ runs: [] }) }));

let companies: { id: string; name: string }[] = [];
vi.mock("../../companies", () => ({ useCompaniesQuery: () => ({ data: companies }) }));

let teams: { id: string; name: string }[] = [];
vi.mock("../../teams", () => ({ useTeamsQuery: () => ({ data: teams }) }));

let cloneIsPending = false;

vi.mock("../mutations", () => ({
  useUpdateProjectProfileMutation: () => ({ mutate: updateMutate, isPending: false }),
  useCreateProjectMutation: () => ({ mutate: createProjectMutate, isPending: false }),
  useUpdateProjectMutation: () => ({
    mutate: updateProjectMutate,
    mutateAsync: updateProjectMutate,
    isPending: false,
  }),
  useDeleteProjectMutation: () => ({ mutate: deleteProjectMutate, isPending: false }),
  useSetProjectSecretsMutation: () => ({ mutate: setSecretsMutate, isPending: false }),
  useDeleteProjectSecretsMutation: () => ({ mutate: deleteSecretsMutate, isPending: false }),
  useCloneProjectMutation: () => ({ mutate: cloneProjectMutate, isPending: cloneIsPending }),
  useMergeProjectPrMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("../../integrations/queries", () => ({
  useIntegrationsQuery: () => ({ data: [] }),
  useChannelItemsQuery: () => ({ data: [] }),
}));

vi.mock("../../integrations/mutations", () => ({
  useCreateIntegrationMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateIntegrationMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteIntegrationMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useSetCredentialsMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useTestIntegrationMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

let searchCompanyId = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
  useSearchParams: () => {
    const params = new URLSearchParams();
    if (searchCompanyId) params.set("companyId", searchCompanyId);
    return params;
  },
}));

beforeEach(() => {
  updateMutate.mockReset();
  createProjectMutate.mockReset();
  updateProjectMutate.mockReset();
  deleteProjectMutate.mockReset();
  setSecretsMutate.mockReset();
  deleteSecretsMutate.mockReset();
  cloneProjectMutate.mockReset();
  replace.mockReset();
  push.mockReset();
  searchCompanyId = "";
  companies = [];
  teams = [];
  projectOverride = {};
  cloneIsPending = false;
  localState = {
    present: true,
    isGitRepo: true,
    resolvedPath: project.path ?? null,
    source: "path",
    cloneRoot: "/Users/karel/zibby-clones",
  };
});

/** Steps the `/projects/new` wizard from basics to its review step. */
async function throughWizard() {
  for (let i = 0; i < 3; i++) await userEvent.click(screen.getByTestId("new-project-next"));
}

describe("ProjectDetailScreen (ZB-06)", () => {
  it("renders the project name from the query", () => {
    render(<ProjectDetailScreen projectId="media-vault" />);
    expect(screen.getAllByText("media-vault").length).toBeGreaterThan(0);
  });

  it("clicking a tab navigates to the [tab] route instead of an internal switch", async () => {
    render(<ProjectDetailScreen projectId="media-vault" tab="overview" />);
    await userEvent.click(screen.getByTestId(`${TabsTestId.Tab}-profile`));
    expect(push).toHaveBeenCalledWith("/projects/media-vault/profile");
  });

  it("labels the secrets tab Environment and links Monitoring there instead of a health panel", () => {
    render(<ProjectDetailScreen projectId="media-vault" tab="overview" />);
    expect(screen.getByTestId(`${TabsTestId.Tab}-secrets`)).toHaveTextContent("Prostředí");
    expect(screen.getByTestId("project-monitoring-link")).toHaveAttribute(
      "href",
      "/projects/media-vault/secrets",
    );
    expect(screen.queryByTestId(ProjectHealthPanelTestId.Root)).toBeNull();
  });

  it("shows the health panel on the Environment tab", () => {
    render(<ProjectDetailScreen projectId="media-vault" tab="secrets" />);
    expect(screen.getByTestId(ProjectHealthPanelTestId.Root)).toBeInTheDocument();
  });

  it("shows the person's name on the profile tab", () => {
    render(<ProjectDetailScreen projectId="media-vault" tab="profile" />);
    expect(screen.getByDisplayValue("Jana")).toBeInTheDocument();
  });

  it("renames the project in place; overview has no edit form", async () => {
    render(<ProjectDetailScreen projectId="media-vault" tab="overview" />);
    expect(screen.queryByTestId("save-basics")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("project-name"));
    const input = screen.getByTestId("project-name-input");
    await userEvent.clear(input);
    await userEvent.type(input, "New{Enter}");
    expect(updateProjectMutate).toHaveBeenCalledTimes(1);
    expect(updateProjectMutate).toHaveBeenCalledWith({
      params: { id: "media-vault" },
      body: { name: "New" },
    });
  });

  it("the header trash button opens the delete confirmation", async () => {
    render(<ProjectDetailScreen projectId="media-vault" tab="overview" />);
    expect(screen.queryByText("Smazat projekt?")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("project-delete"));
    expect(screen.getByText("Smazat projekt?")).toBeInTheDocument();
  });

  it("saves team on button click", async () => {
    render(<ProjectDetailScreen projectId="media-vault" tab="profile" />);
    await userEvent.click(screen.getByTestId("save-team"));
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        params: { id: "media-vault" },
        body: expect.objectContaining({ identity: expect.any(Object) }),
      }),
      expect.any(Object),
    );
  });

  it("lists the accounts serving the project read-only — no connect control", () => {
    render(<ProjectDetailScreen projectId="media-vault" tab="integrations" />);
    expect(
      screen.getByTestId(`${ProjectIntegrationsPanelTestId.Row}-team-slack`),
    ).toHaveTextContent("Team Slack");
    expect(screen.queryByTestId(ConnectionTileTestId.Add)).not.toBeInTheDocument();
  });

  describe("new project mode", () => {
    it("shows only the basics wizard — no team/integrations until saved", () => {
      render(<ProjectDetailScreen />);
      expect(screen.getByTestId("new-project-wizard")).toBeInTheDocument();
      expect(screen.queryByTestId("save-team")).not.toBeInTheDocument();
    });

    it("creates the project and redirects to its detail page", async () => {
      render(<ProjectDetailScreen />);
      const nameField = screen.getByPlaceholderText("media-vault");
      await userEvent.type(nameField, "Alpha");
      await throughWizard();
      await userEvent.click(screen.getByTestId("save-basics"));
      expect(createProjectMutate).toHaveBeenCalledWith(
        expect.objectContaining({ body: expect.objectContaining({ id: "alpha", name: "Alpha" }) }),
        expect.objectContaining({ onSuccess: expect.any(Function) }),
      );
    });

    describe("pre-linked to a company via ?companyId=", () => {
      beforeEach(() => {
        searchCompanyId = "acme";
        companies = [{ id: "acme", name: "Acme" }];
      });

      it("includes the companyId in the create body on save", async () => {
        render(<ProjectDetailScreen />);
        await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
        await throughWizard();
        await userEvent.click(screen.getByTestId("save-basics"));
        expect(createProjectMutate).toHaveBeenCalledWith(
          expect.objectContaining({
            body: expect.objectContaining({ id: "alpha", name: "Alpha", companyId: "acme" }),
          }),
          expect.objectContaining({ onSuccess: expect.any(Function) }),
        );
      });
    });
  });

  describe("local-clone state", () => {
    it("shows the missing-clone banner with the clone button disabled without a gitRemote", () => {
      localState = {
        present: false,
        isGitRepo: false,
        resolvedPath: null,
        source: "none",
        cloneRoot: "/Users/karel/zibby-clones",
      };
      render(<ProjectDetailScreen projectId="media-vault" />);
      expect(screen.getByTestId("local-state-missing-banner")).toBeInTheDocument();
      expect(screen.getByTestId("clone-project")).toBeDisabled();
    });

    it("dispatches the clone mutation when gitRemote is set", async () => {
      localState = {
        present: false,
        isGitRepo: false,
        resolvedPath: null,
        source: "none",
        cloneRoot: "/Users/karel/zibby-clones",
      };
      projectOverride = { gitRemote: "git@github.com:acme/media-vault.git" };
      render(<ProjectDetailScreen projectId="media-vault" />);
      const button = screen.getByTestId("clone-project");
      await userEvent.click(button);
      expect(cloneProjectMutate).toHaveBeenCalledWith({ params: { id: "media-vault" }, body: {} });
    });
  });

  it("locks the derived recipes project", () => {
    projectOverride = { system: { kind: "recipes", derived: true } };
    render(<ProjectDetailScreen projectId="media-vault" />);
    expect(screen.getByTestId("project-system-badge")).toBeInTheDocument();
    expect(screen.queryByTestId("project-delete")).not.toBeInTheDocument();
    expect(screen.queryByTestId("project-setting-gitRemote")).not.toBeInTheDocument();
    projectOverride = {};
  });
});
