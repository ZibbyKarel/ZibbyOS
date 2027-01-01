import { expect, test } from "@playwright/test";

/**
 * ZB-14 — Information Architecture "Flow A: Submitting a task", steps 02-03
 * (`design/ZibbyCorp/Information Architecture.dc.html`): the operator submits a
 * task in the new-task sheet (opened with the `N` key, in the floating window) with an explicit department entry
 * (the COO classifier override), and the dispatched run opens on the Bridge.
 *
 * NOT covered here, and why: a department's workflow actually running the task
 * needs a real `claude` agent run, and this sandbox has no working `claude` CLI.
 * Signal-driven follow-up work is an automation concern now (see
 * `docs/api/automations.md`). This spec asserts only what is deterministic from
 * the create-task request itself: the run is dispatched and opens.
 */
test("new task with an explicit department entry: the run opens", async ({ page }) => {
  const unique = Date.now().toString(36);

  // Not the Bridge: there `N` adds a paper to the sheet instead of opening the new-task form.
  await page.goto("/work/goals");
  await expect(page.getByTestId("subnav-root")).toContainText("Goals");
  await page.keyboard.press("n");

  await page.getByLabel("Title (optional)").fill(`Flow A task ${unique}`);
  await page.getByLabel("Entry").click();
  await page.getByRole("option", { name: /dev/i }).first().click();
  await page
    .getByPlaceholder(/Describe the task/)
    .fill("A Flow A smoke-spec task, routed to a department.");
  await page.getByRole("button", { name: "Run", exact: true }).click();

  // Dispatch lands on the Bridge with the run open in its detail sheet — the durable
  // outcome, not a toast.
  await expect(page).toHaveURL(/\/dashboard\?run=[^&]+$/, { timeout: 30000 });
  await expect(page.getByRole("dialog", { name: new RegExp(`Flow A task ${unique}`) })).toBeVisible(
    { timeout: 20000 },
  );
});
