import { expect, test } from "@playwright/test";

/**
 * Throughline: a gated agent's run pauses and surfaces a pending approval; confirming
 * it resumes the run. This is the identity-core UI: ZIBBY never acts on its own — a
 * human decides. Pending approvals live in the queue on `/activity/approvals`, as
 * row-density `ApprovalCard`s with single-click approve.
 */
test("confirm a pending approval from the approvals queue", async ({ page }) => {
  await page.goto("/activity/approvals");

  // The seeded gated run is the only pending approval owned by "Gated Agent"
  // (`e2e/global-setup.ts`'s agent id is "gated-agent", its display `name` —
  // the approval's `skill` field, `ApprovalCard`'s `agentName` — is "Gated
  // Agent") — filter on that stable name rather than a greedy `.first()` (the
  // shared queue can carry other pending approvals from other specs in the
  // same worker).
  const gatedCard = page
    .getByTestId("approval-card-root")
    .filter({ has: page.getByTestId("approval-card-name").getByText("Gated Agent") });
  await expect(gatedCard).toBeVisible({ timeout: 20000 });

  const approve = gatedCard.getByTestId("approval-card-approve");
  await expect(approve).toBeVisible({ timeout: 20000 });
  await approve.click();

  // Assert the DURABLE outcome, not the transient UI: approving resolves the approval
  // and resumes the run, so the pending-approvals query refetches without it.
  await expect(gatedCard).toHaveCount(0, { timeout: 20000 });
});

/**
 * Operator-token guard in a real browser: without the token an approve click is rejected
 * (401 → the "operator token" toast) and the approval stays pending.
 */
test("approve without the operator token shows the 401 hint", async ({ page, request }) => {
  await page.addInitScript(() => localStorage.removeItem("zibby.operatorToken"));
  await page.goto("/activity/approvals");
  const card = page.getByTestId("approval-card-root").first();
  await expect(card).toBeVisible({ timeout: 20000 });
  const pendingBefore = await request.get("http://localhost:3333/api/approvals", {
    params: { status: "pending" },
  });
  const before = ((await pendingBefore.json()) as unknown[]).length;
  await card.getByTestId("approval-card-approve").click();
  await expect(page.getByText(/operator token/i)).toBeVisible({ timeout: 10000 });
  const after = await request.get("http://localhost:3333/api/approvals", {
    params: { status: "pending" },
  });
  expect(((await after.json()) as unknown[]).length).toBe(before);
});
