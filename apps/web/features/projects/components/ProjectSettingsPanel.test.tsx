import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { DropdownTestId } from "@zibby/design-system";
import type { Project } from "@zibby/contracts";
import { fireEvent, renderWithProviders as render, screen } from "../../../test/render";
import { toastBus } from "../../../components/Toaster/toastBus";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";

const project: Project = {
  id: "vault",
  name: "Vault",
  path: "~/p/vault",
  gitRemote: "git@github.com:acme/vault.git",
  baseBranch: "develop",
  budget: { weeklyRuns: 9, monthlyCostCapUsd: 40 },
  healthCheck: { url: "https://x.test/health", intervalSec: 300 },
};

function setup(overrides: Partial<Project> = {}, saving = false) {
  const onSave = vi.fn();
  render(
    <ProjectSettingsPanel
      categories={[]}
      onSave={onSave}
      project={{ ...project, ...overrides }}
      saving={saving}
    />,
  );
  return onSave;
}

// Opens the cell (unless a rejected value left its editor open) and submits `value`.
async function edit(field: string, value: string) {
  if (!screen.queryByTestId(`project-setting-${field}-input`)) {
    await userEvent.click(screen.getByTestId(`project-setting-${field}`));
  }
  const input = screen.getByTestId(`project-setting-${field}-input`);
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

describe("ProjectSettingsPanel", () => {
  const toasts: unknown[] = [];
  let unsubscribe = () => {};
  beforeEach(() => {
    toasts.length = 0;
    unsubscribe = toastBus.subscribe((t) => toasts.push(t));
  });
  afterEach(() => unsubscribe());

  it("saves wipLimit", async () => {
    const onSave = setup();
    await edit("wipLimit", "2");
    expect(onSave).toHaveBeenCalledWith({ budget: { ...project.budget, wipLimit: 2 } });
  });

  it("a budget cap edit keeps the sibling caps", async () => {
    const onSave = setup();
    await edit("dailyRuns", "5");
    expect(onSave).toHaveBeenCalledWith({ budget: { ...project.budget, dailyRuns: 5 } });
  });

  it("clearing the base branch saves null; clearing git remote reverts", async () => {
    const onSave = setup();
    await edit("baseBranch", "");
    expect(onSave).toHaveBeenCalledWith({ baseBranch: null });
    onSave.mockClear();
    await edit("gitRemote", "");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("env lines split on the first =, blank keys dropped", async () => {
    const onSave = setup();
    await edit("env", "A=1\nB=x=y\n=z");
    expect(onSave).toHaveBeenCalledWith({ env: { A: "1", B: "x=y" } });
  });

  it("ci checks save one per line, [] when cleared", async () => {
    const onSave = setup({ ciIgnoredChecks: ["lint"] });
    await edit("ciIgnoredChecks", "lint\n typecheck ");
    expect(onSave).toHaveBeenLastCalledWith({ ciIgnoredChecks: ["lint", "typecheck"] });
    await edit("ciIgnoredChecks", "");
    expect(onSave).toHaveBeenLastCalledWith({ ciIgnoredChecks: [] });
  });

  it("an invalid interval toasts and does not save; a valid one keeps the url", async () => {
    const onSave = setup();
    await edit("healthInterval", "5");
    expect(onSave).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
    await edit("healthInterval", "60");
    expect(onSave).toHaveBeenCalledWith({
      healthCheck: { url: "https://x.test/health", intervalSec: 60 },
    });
  });

  it("an invalid budget cap toasts and does not save", async () => {
    const onSave = setup();
    for (const raw of ["0", "-1", "abc", "1.5"]) await edit("dailyRuns", raw);
    expect(onSave).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(4);
  });

  it("clearing the health url saves null", async () => {
    const onSave = setup();
    await edit("healthUrl", "");
    expect(onSave).toHaveBeenCalledWith({ healthCheck: null });
  });

  it("budget and health cells lock while saving; interval locks without a url", () => {
    setup({}, true);
    expect(screen.getByTestId("project-setting-weeklyRuns")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByTestId("project-setting-healthUrl")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByTestId("project-setting-healthInterval")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("the interval is disabled without a health url", () => {
    setup({ healthCheck: undefined });
    expect(screen.getByTestId("project-setting-healthInterval")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("picking draft saves the PR mode", async () => {
    const onSave = setup();
    await userEvent.click(screen.getByTestId(DropdownTestId.Trigger));
    const draft = screen
      .getAllByTestId(DropdownTestId.Option)
      .find((o) => o.textContent === "Koncept");
    await userEvent.click(draft as HTMLElement);
    expect(onSave).toHaveBeenCalledWith({ prOpenMode: "draft" });
  });
});
