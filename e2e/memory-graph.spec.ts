import { type Page, expect, test } from "@playwright/test";

/**
 * Throughline: the Brain screen (`/knowledge/brain`) shows the real vault as a graph
 * plus a read-only file tree and a note reader; selecting a row opens the note. The
 * assertions go through the tree, the graph's text twin (the canvas has no DOM nodes).
 */
const row = (page: Page, id: string) => page.getByTestId(`tree-view-row-${id}`);

/** The tree starts folded into a rail. */
async function openTree(page: Page): Promise<void> {
  await page.goto("/knowledge/brain");
  await page.getByTestId("brain-tree-rail").click();
}

test("the vault lists seeded notes and opens one on selection", async ({ page }) => {
  await openTree(page);

  // Nodes from the seeded vault (MEMORY → rohlik → zibby).
  await expect(row(page, "vault:MEMORY")).toBeVisible();
  await row(page, "tree:vault:knowledge").click();
  await expect(row(page, "vault:rohlik")).toBeVisible();

  await row(page, "vault:zibby").click();
  await expect(page).toHaveURL(/[?&]note=vault%3Azibby(&|$)/);

  // The reader shows the selected note's body.
  await expect(page.getByTestId("brain-zone-note")).toContainText("The orchestrator note.");
});

test("vault search marks the matching notes", async ({ page }) => {
  await openTree(page);
  await page.getByRole("textbox", { name: "Search the brain" }).fill("orchestrator");

  // zibby's body contains "orchestrator": one hit; a search opens every branch and fades
  // the notes that do not match.
  await expect(page.getByTestId("search-input-count")).toHaveText("1");
  await expect(row(page, "vault:zibby")).not.toHaveClass(/opacity-40/);
  await expect(row(page, "vault:rohlik")).toHaveClass(/opacity-40/);
});

test("the tree lists today's daily note", async ({ page }) => {
  await openTree(page);
  const today = new Date().toISOString().slice(0, 10);
  await row(page, "tree:vault:daily").click();
  await expect(row(page, `vault:${today}`)).toBeVisible();
});

test("a note written in the note dock shows up in the brain", async ({ page }) => {
  await openTree(page);
  await page.getByTestId("vault-note-new").click();

  // The first line is the title; the id is its slug plus a suffix.
  await page.getByRole("textbox", { name: "Note", exact: true }).fill("Spec Created Note");
  await page.getByTestId("note-dock-save").click();
  await expect(page.getByTestId("note-dock-save")).toHaveCount(0);

  await page.getByRole("textbox", { name: "Search the brain" }).fill("Spec Created Note");
  await expect(
    page.locator('[data-testid^="tree-view-row-vault:spec-created-note-"]').first(),
  ).toBeVisible();
});
