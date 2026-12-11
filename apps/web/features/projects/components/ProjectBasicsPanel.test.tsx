import { fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DropdownTestId, IconTileTestId, LogoUploadTestId } from "@zibby/design-system";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders as render, screen } from "../../../test/render";
import { toastBus } from "../../../components/Toaster/toastBus";
import { ProjectBasicsPanel } from "./ProjectBasicsPanel";

describe("ProjectBasicsPanel logo upload", () => {
  it("shows the glyph fallback when no logo is set", () => {
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={vi.fn()} />);
    expect(screen.queryByTestId(IconTileTestId.Image)).not.toBeInTheDocument();
  });

  it("previews a valid image and clears it via Remove", async () => {
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={vi.fn()} />);
    const input = screen.getByTestId(LogoUploadTestId.Input);
    const file = new File(["fake-bytes"], "logo.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);

    const img = await screen.findByTestId(IconTileTestId.Image);
    expect(img.getAttribute("src")).toMatch(/^data:image\/png;base64,/);

    await userEvent.click(screen.getByTestId(LogoUploadTestId.Remove));
    expect(screen.queryByTestId(IconTileTestId.Image)).not.toBeInTheDocument();
  });

  it("exposes the hover-change control on the logo (todo #21)", () => {
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={vi.fn()} />);
    expect(screen.getByTestId(LogoUploadTestId.Change)).toHaveAccessibleName("Změnit logo");
  });

  it("sends logo: null only when an existing logo is removed", async () => {
    const onSave = vi.fn();
    const project = { id: "a", name: "Alpha", path: "~/a", logo: "/avatars/x.png" };
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} project={project} />);
    await userEvent.click(screen.getByTestId("save-basics"));
    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("logo");
    await userEvent.click(screen.getByTestId(LogoUploadTestId.Remove));
    await userEvent.click(screen.getByTestId("save-basics"));
    expect(onSave.mock.calls[1]?.[0]).toHaveProperty("logo", null);
  });

  it("includes the uploaded logo in the saved body", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);
    const input = screen.getByTestId(LogoUploadTestId.Input);
    const file = new File(["fake-bytes"], "logo.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);
    await screen.findByTestId(IconTileTestId.Image);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ logo: expect.stringMatching(/^data:image\/png;base64,/) }),
    );
  });

  it("rejects a non-image file with a toast and keeps the glyph", async () => {
    const emitSpy = vi.spyOn(toastBus, "emit");
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={vi.fn()} />);
    const input = screen.getByTestId(LogoUploadTestId.Input);
    const file = new File(["not an image"], "doc.pdf", { type: "application/pdf" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);

    expect(emitSpy).toHaveBeenCalled();
    expect(screen.queryByTestId(IconTileTestId.Image)).not.toBeInTheDocument();
  });

  it("rejects an oversized image with a toast and keeps the glyph", async () => {
    const emitSpy = vi.spyOn(toastBus, "emit");
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={vi.fn()} />);
    const input = screen.getByTestId(LogoUploadTestId.Input);
    // Over the 512 KB cap.
    const bytes = new Uint8Array(530_000);
    const file = new File([bytes], "big.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);

    await waitFor(() => expect(emitSpy).toHaveBeenCalled());
    expect(screen.queryByTestId(IconTileTestId.Image)).not.toBeInTheDocument();
  });
});

describe("ProjectBasicsPanel dollar caps (Phase 12)", () => {
  it("saves the three dollar caps entered alongside the run caps", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.type(screen.getByLabelText("$ / den"), "5");
    await userEvent.type(screen.getByLabelText("$ / týden"), "20");
    await userEvent.type(screen.getByLabelText("$ / měsíc"), "80");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        budget: expect.objectContaining({
          dailyCostCapUsd: 5,
          weeklyCostCapUsd: 20,
          monthlyCostCapUsd: 80,
        }),
      }),
    );
  });

  it("prefills the dollar-cap fields from the existing project", () => {
    render(
      <ProjectBasicsPanel
        categories={[]}
        isNew={false}
        onSave={vi.fn()}
        project={{
          id: "alpha",
          name: "Alpha",
          path: "~/Projects/alpha",
          budget: { dailyCostCapUsd: 5 },
        }}
      />,
    );
    expect(screen.getByLabelText("$ / den")).toHaveValue("5");
    expect(screen.getByLabelText("$ / týden")).toHaveValue("");
  });

  it("omits budget entirely when every run- and dollar-cap field is blank", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ budget: undefined }));
  });
});

describe("ProjectBasicsPanel category selector (Phase 98)", () => {
  const categories = [
    { name: "Dev", glyph: "code" },
    { name: "Ops", glyph: "code" },
  ];

  it("renders no category selector when there are no categories", () => {
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={vi.fn()} />);
    expect(screen.queryByLabelText("Kategorie")).not.toBeInTheDocument();
  });

  it("offers a 'no category' option alongside every category", async () => {
    const user = userEvent.setup();
    render(<ProjectBasicsPanel categories={categories} isNew={false} onSave={vi.fn()} />);

    await user.click(screen.getByLabelText("Kategorie"));
    const labels = screen.getAllByTestId(DropdownTestId.Option).map((o) => o.textContent);
    expect(labels).toEqual(["Bez kategorie", "Dev", "Ops"]);
  });

  it("saves the picked category name", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<ProjectBasicsPanel categories={categories} isNew={false} onSave={onSave} />);

    await user.click(screen.getByLabelText("Kategorie"));
    const opsOption = screen
      .getAllByTestId(DropdownTestId.Option)
      .find((o) => o.textContent === "Ops");
    await user.click(opsOption!);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ category: "Ops" }));
  });

  it("saves undefined when 'no category' is picked", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(
      <ProjectBasicsPanel
        categories={categories}
        isNew={false}
        onSave={onSave}
        project={{ id: "alpha", name: "Alpha", category: "Dev" }}
      />,
    );

    await user.click(screen.getByLabelText("Kategorie"));
    const noneOption = screen
      .getAllByTestId(DropdownTestId.Option)
      .find((o) => o.textContent === "Bez kategorie");
    await user.click(noneOption!);
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ category: undefined }));
  });
});

describe("ProjectBasicsPanel prOpenMode field (NS2 F0b)", () => {
  it("renders the selector defaulting to Ready and omits prOpenMode from the saved body", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    expect(screen.getByLabelText("Režim otevírání PR")).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ prOpenMode: undefined }));
  });

  it("seeds Draft from an existing project and includes it in the saved body", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(
      <ProjectBasicsPanel
        categories={[]}
        isNew={false}
        onSave={onSave}
        project={{
          id: "alpha",
          name: "Alpha",
          path: "~/Projects/alpha",
          prOpenMode: "draft",
        }}
      />,
    );

    await user.click(screen.getByTestId("save-basics"));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ prOpenMode: "draft" }));
  });

  it("picking Draft includes prOpenMode: draft in the saved body", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    await user.click(screen.getByLabelText("Režim otevírání PR"));
    const draftOption = screen
      .getAllByTestId(DropdownTestId.Option)
      .find((o) => o.textContent === "Koncept");
    await user.click(draftOption!);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ prOpenMode: "draft" }));
  });
});

describe("ProjectBasicsPanel ciIgnoredChecks field", () => {
  it("saves one trimmed entry per line, dropping empty lines", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);
    await user.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await user.type(
      screen.getByLabelText("Ignorované CI checky"),
      "  Review approved by everyone {Enter}{Enter}/^lint/",
    );
    await user.click(screen.getByTestId("save-basics"));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ ciIgnoredChecks: ["Review approved by everyone", "/^lint/"] }),
    );
  });

  it("clearing a stored list sends [] and an untouched empty field omits it", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    const { unmount } = render(
      <ProjectBasicsPanel
        categories={[]}
        isNew={false}
        onSave={onSave}
        project={{ id: "alpha", name: "Alpha", path: "~/a", ciIgnoredChecks: ["x"] }}
      />,
    );
    expect(screen.getByLabelText("Ignorované CI checky")).toHaveValue("x");
    await user.clear(screen.getByLabelText("Ignorované CI checky"));
    await user.click(screen.getByTestId("save-basics"));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ ciIgnoredChecks: [] }));
    unmount();
    const onSave2 = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave2} />);
    await user.type(screen.getByPlaceholderText("media-vault"), "B");
    await user.click(screen.getByTestId("save-basics"));
    expect(onSave2).toHaveBeenCalledWith(expect.objectContaining({ ciIgnoredChecks: undefined }));
  });
});

describe("ProjectBasicsPanel baseBranch field", () => {
  it("saves the trimmed branch, undefined when empty, and null when clearing a stored one", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const { unmount } = render(
      <ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />,
    );
    await user.type(screen.getByPlaceholderText("media-vault"), "A");
    await user.type(screen.getByLabelText("Základní větev"), " develop ");
    await user.click(screen.getByTestId("save-basics"));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ baseBranch: "develop" }));
    unmount();

    const onSave2 = vi.fn();
    const { unmount: unmount2 } = render(
      <ProjectBasicsPanel
        categories={[]}
        isNew={false}
        onSave={onSave2}
        project={{ id: "alpha", name: "Alpha", path: "~/a", baseBranch: "develop" }}
      />,
    );
    expect(screen.getByLabelText("Základní větev")).toHaveValue("develop");
    await user.clear(screen.getByLabelText("Základní větev"));
    await user.click(screen.getByTestId("save-basics"));
    expect(onSave2).toHaveBeenCalledWith(expect.objectContaining({ baseBranch: null }));
    unmount2();

    const onSave3 = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave3} />);
    await user.type(screen.getByPlaceholderText("media-vault"), "B");
    await user.click(screen.getByTestId("save-basics"));
    expect(onSave3).toHaveBeenCalledWith(expect.objectContaining({ baseBranch: undefined }));
  });
});

describe("ProjectBasicsPanel gitRemote field (Phase 77)", () => {
  it("seeds the field from the existing project", () => {
    render(
      <ProjectBasicsPanel
        categories={[]}
        isNew={false}
        onSave={vi.fn()}
        project={{
          id: "alpha",
          name: "Alpha",
          path: "~/Projects/alpha",
          gitRemote: "git@github.com:acme/alpha.git",
        }}
      />,
    );
    expect(screen.getByDisplayValue("git@github.com:acme/alpha.git")).toBeInTheDocument();
  });

  it("starts empty for a new project and submits undefined when left blank", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ gitRemote: undefined }));
  });

  it("includes the trimmed gitRemote in the saved body", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.type(
      screen.getByPlaceholderText("git@github.com:org/repo.git"),
      "  git@github.com:acme/alpha.git  ",
    );
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ gitRemote: "git@github.com:acme/alpha.git" }),
    );
  });
});

describe("ProjectBasicsPanel health check (TODO 11)", () => {
  const existing = {
    id: "alpha",
    name: "Alpha",
    path: "~/Projects/alpha",
    healthCheck: { url: "https://alpha.test/health", intervalSec: 120 },
  };

  it("saves healthCheck { url, intervalSec } when both are entered", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.type(screen.getByLabelText("Health URL"), "https://alpha.test/health");
    await userEvent.clear(screen.getByLabelText("Interval kontroly (s)"));
    await userEvent.type(screen.getByLabelText("Interval kontroly (s)"), "90");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        healthCheck: { url: "https://alpha.test/health", intervalSec: 90 },
      }),
    );
  });

  it("defaults the interval to 300 when only a URL is entered", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.type(screen.getByLabelText("Health URL"), "https://alpha.test/health");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        healthCheck: { url: "https://alpha.test/health", intervalSec: 300 },
      }),
    );
  });

  it("omits healthCheck when no URL was ever set", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("healthCheck");
  });

  it("prefills from the project and saves null when the URL is cleared", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} project={existing} />);
    expect(screen.getByLabelText("Health URL")).toHaveValue("https://alpha.test/health");
    expect(screen.getByLabelText("Interval kontroly (s)")).toHaveValue("120");

    await userEvent.clear(screen.getByLabelText("Health URL"));
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ healthCheck: null }));
  });

  it.each(["5", "4000", "abc", "90.5"])(
    "blocks the save with a field error for the invalid interval %s",
    async (value) => {
      const onSave = vi.fn();
      render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

      await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
      await userEvent.type(screen.getByLabelText("Health URL"), "https://alpha.test/health");
      await userEvent.clear(screen.getByLabelText("Interval kontroly (s)"));
      await userEvent.type(screen.getByLabelText("Interval kontroly (s)"), value);
      await userEvent.click(screen.getByTestId("save-basics"));

      expect(onSave).not.toHaveBeenCalled();
      expect(await screen.findByText("Interval musí být 30–3600 s")).toBeInTheDocument();
    },
  );

  it("defaults a blank interval to 300", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel categories={[]} isNew={false} onSave={onSave} />);

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await userEvent.type(screen.getByLabelText("Health URL"), "https://alpha.test/health");
    await userEvent.clear(screen.getByLabelText("Interval kontroly (s)"));
    await userEvent.click(screen.getByTestId("save-basics"));

    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        healthCheck: { url: "https://alpha.test/health", intervalSec: 300 },
      }),
    );
  });
});

describe("ProjectBasicsPanel new-project wizard", () => {
  const next = () => userEvent.click(screen.getByTestId("new-project-next"));
  const currentStep = () =>
    screen.getByTestId("new-project-steps").querySelector("[data-current]")?.textContent;

  it("gates the first step on the name and only creates from the review step", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel isNew categories={[]} onSave={onSave} />);
    expect(screen.getByTestId("new-project-next")).toBeDisabled();
    expect(screen.queryByTestId("save-basics")).toBeNull();

    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await next();
    expect(currentStep()).toContain("2");
    await userEvent.type(screen.getByLabelText("Git remote"), " git@github.com:o/r.git ");
    await next();
    await next();
    expect(onSave).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId("save-basics"));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Alpha", gitRemote: "git@github.com:o/r.git" }),
    );
  });

  it("creates the same body from values entered across every step", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    const cats = [{ name: "Ops", glyph: "code" }];
    render(<ProjectBasicsPanel isNew categories={cats} onSave={onSave} />);
    // basics
    await user.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await user.click(screen.getByLabelText("Kategorie"));
    await user.click(
      screen.getAllByTestId(DropdownTestId.Option).find((o) => o.textContent === "Ops")!,
    );
    await user.type(screen.getByLabelText("Popis"), "Desc");
    await next();
    // repository
    await user.type(screen.getByLabelText("Git remote"), "git@github.com:o/r.git");
    await user.click(screen.getByLabelText("Režim otevírání PR"));
    await user.click(
      screen.getAllByTestId(DropdownTestId.Option).find((o) => o.textContent === "Koncept")!,
    );
    await user.type(screen.getByLabelText("Základní větev"), "develop");
    await user.type(screen.getByPlaceholderText("https://example.com/health"), "https://x.io");
    await next();
    // limits and environment
    await user.type(screen.getByLabelText("běhů / den"), "4");
    await user.type(screen.getByLabelText("$ / den"), "2.5");
    await user.click(screen.getByText("Přidat proměnnou"));
    await user.type(screen.getByPlaceholderText("NODE_ENV"), "MODE");
    await user.type(screen.getByPlaceholderText("production"), "prod");
    await next();
    // review → create
    await user.click(screen.getByTestId("save-basics"));
    expect(onSave).toHaveBeenCalledWith({
      name: "Alpha",
      desc: "Desc",
      category: "Ops",
      gitRemote: "git@github.com:o/r.git",
      budget: { dailyRuns: 4, dailyCostCapUsd: 2.5 },
      env: { MODE: "prod" },
      prOpenMode: "draft",
      baseBranch: "develop",
      ciIgnoredChecks: undefined,
      healthCheck: { url: "https://x.io", intervalSec: 300 },
    });
  });

  it("submitting the form (Enter) on an early step advances instead of creating", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel isNew categories={[]} onSave={onSave} />);
    const name = screen.getByPlaceholderText("media-vault");
    await userEvent.type(name, "Alpha");
    const form = name.closest("form");
    if (!form) throw new Error("no form");
    fireEvent.submit(form);
    await waitFor(() => expect(currentStep()).toContain("2"));
    fireEvent.submit(form);
    await waitFor(() => expect(currentStep()).toContain("3"));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("Back returns to the previous step with the values kept", async () => {
    render(<ProjectBasicsPanel isNew categories={[]} onSave={vi.fn()} />);
    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await next();
    await userEvent.click(screen.getByTestId("new-project-back"));
    expect(screen.getByPlaceholderText("media-vault")).toHaveValue("Alpha");
  });

  it("stops on the repository step with the error for an invalid health interval", async () => {
    const onSave = vi.fn();
    render(<ProjectBasicsPanel isNew categories={[]} onSave={onSave} />);
    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await next();
    await userEvent.type(screen.getByPlaceholderText("https://example.com/health"), "https://x.io");
    const interval = screen.getByPlaceholderText("300");
    await userEvent.clear(interval);
    await userEvent.type(interval, "5");
    await next();
    expect(currentStep()).toContain("2");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("reviews env keys, never their values", async () => {
    render(<ProjectBasicsPanel isNew categories={[]} onSave={vi.fn()} />);
    await userEvent.type(screen.getByPlaceholderText("media-vault"), "Alpha");
    await next();
    await next();
    await userEvent.click(screen.getByText("Přidat proměnnou"));
    await userEvent.type(screen.getByPlaceholderText("NODE_ENV"), "API_KEY");
    await userEvent.type(screen.getByPlaceholderText("production"), "s3cret");
    await next();
    const review = screen.getByTestId("new-project-wizard");
    expect(review).toHaveTextContent("API_KEY");
    expect(review).not.toHaveTextContent("s3cret");
  });
});
