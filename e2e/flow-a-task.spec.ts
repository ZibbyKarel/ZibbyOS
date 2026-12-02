import { expect, test } from "@playwright/test";

/**
 * ZB-14 — Information Architecture "Flow A: Submitting a task", steps 02-03
 * (`design/ZibbyCorp/Information Architecture.dc.html`): the operator submits a
 * task in the new-task sheet (opened with the `N` key) with an explicit department entry
 * (the COO classifier override), and the dispatched run's page opens.
 *
 * NOT covered here, and why: a department's workflow actually running the task
 * needs a real `claude` agent run, and this sandbox has no working `claude` CLI.
 * Signal-driven follow-up work is an automation concern now (see
 * `docs/api/automations.md`). This spec asserts only what is deterministic from
 * the create-task request itself: the run is dispatched and its page opens.
 */
test("new task with an explicit department entry: the run opens", async ({ page }) => {
  const unique = Date.now().toString(36);

  await page.goto("/overview");
  await page.keyboard.press("n");

  await page.getByLabel("Title (optional)").fill(`Flow A task ${unique}`);
  await page.getByLabel("Entry").click();
  await page.getByRole("option", { name: /dev/i }).first().click();
  await page
    .getByPlaceholder(/Describe the task/)
    .fill("A Flow A smoke-spec task, routed to a department.");
  await page.getByRole("button", { name: "Run", exact: true }).click();

  // The sheet dispatches and routes to `/activity/runs/<id>` — the durable outcome, not a toast.
  await expect(page).toHaveURL(/\/activity\/runs\/[^/?]+$/, { timeout: 30000 });
});
