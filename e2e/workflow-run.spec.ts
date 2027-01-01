import { expect, test } from "@playwright/test";

/**
 * Throughline: the seeded workflow is listed on its owning department's workflow
 * board, its detail renders the PhaseChain (the contract → DS visualization of the
 * handoff chain), and "Run workflow" opens the standard New Task composer pre-locked
 * to that workflow — the operator describes the task and it dispatches straight
 * through the workflow. Run *correctness* (handoff, loop fuse) is covered by the fast
 * API e2e; here it's the list → detail → dispatch UI path.
 *
 * ZB-06/ZB-13: the old standalone `/workflows` catalog is gone — `/workflows/[id]`
 * now resolves the workflow's owning department server-side and redirects to
 * `/workforce/departments/<dept>/workflows/<id>` (ROUTE-MAP §2); the seeded "Demo Pipe"
 * (`e2e/global-setup.ts`) is owned by the `dev` department, so this goes straight
 * there instead of round-tripping through the old catalog.
 */
test("open a workflow, see its phase chain, and run it via the task composer", async ({ page }) => {
  await page.goto("/workforce/departments/dev/workflows/demo-pipe");

  // The detail shows the phase chain for the selected workflow.
  await expect(page.getByRole("application", { name: "Workflow canvas, read-only" })).toBeVisible();

  // "Run workflow" opens the standard composer with this workflow pre-selected as the
  // dispatch target (a pre-fill, not a lock — classification still runs and the operator
  // can change it). The plan preview names the chosen target.
  await page.getByRole("button", { name: "Run workflow" }).click();
  // The composer is the floating new-task window.
  const dialog = page.getByTestId("chat-dock-root");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("ZIBBY will hand this to Demo Pipe")).toBeVisible();

  // Describe the task and dispatch it straight through the workflow.
  await dialog.getByTestId("command-line-input").fill("run the demo pipe");
  await dialog.getByRole("button", { name: "Run", exact: true }).click();

  // Dispatched → the Bridge, with the run open in its detail sheet.
  await expect(page).toHaveURL(/\/dashboard\?run=[^&]+$/, { timeout: 30000 });
  await expect(page.getByRole("dialog", { name: "run the demo pipe" })).toBeVisible({
    timeout: 20000,
  });
});
