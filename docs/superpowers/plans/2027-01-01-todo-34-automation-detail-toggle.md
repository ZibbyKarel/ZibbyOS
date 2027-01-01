# Automation detail enable toggle (G19: TODO 34 + 35) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an on/off `Toggle` to the automation detail page (`/work/automations/:id`) that matches the one on the automation card. TODO 34 (moving `lastFiredAt` out of the recipes repo) is already done in code, and this plan only checks it.

**Architecture:** `DetailScreen.tsx` already gets `useUpdateAutomationMutation`, whose list invalidation also refreshes the detail query (`["automations","detail",id]` is nested under `["automations"]`). The toggle goes in the `DetailLayout` `status` slot, next to the existing `StatusDot`. It sends `{ enabled: !automation.enabled }` straight away, the same PATCH the card sends. It is not part of the Save draft. It is locked on an unarmed company's automation, just like the card (`otherMachine`).

**Tech Stack:** Next.js 15 / React 19, next-intl, TanStack Query (ts-rest), `@zibby/design-system` `Toggle`, vitest + Testing Library.

**Spec:** docs/superpowers/specs/2027-01-01-todo-34.md

## Global Constraints

- pnpm only. apps/web builds UI from `@zibby/design-system` only: no Tailwind classes, no inline `style`.
- Czech UI copy goes through next-intl. Reuse the existing `automations.active` ("aktivní"), `automations.off` ("vypnuto") and `automations.toggleLabel` ("Zapnout {name}") keys. No new strings.
- No `any`. Per-file validation: `pnpm exec prettier --write <file>`, `pnpm exec eslint --fix <file>`, `pnpm exec vitest run <test> --project web`.
- No contract change: `PATCH /api/automations/:id` already takes a partial `{ enabled }`, and system automations are allowed to change `enabled`.

## Already done: TODO 34 (checked against current code)

Commits `8a5b97b87` ("keep lastFiredAt in the data root, not the recipes checkout") and `7d89c4a65` did this.

- State file: `AutomationsStorageService` (`apps/api/src/automations/automations.storage.service.ts`) reads and writes `<ZIBBY_DATA_DIR>/automations-state.json`. You can override it with the DI token `AUTOMATIONS_STATE_FILE` or the env var of the same name.
- Reading: `get`/`list` put `lastFiredAt` from the state file on top of each automation.
- Writing: `markFired` writes only the state file. `serialize()` removes `lastFiredAt`, so every recipe write (create, update, seed heal) drops the old field.
- Migration: `onModuleInit` copies each recipe-file `lastFiredAt` into the state once, and never overwrites an existing state entry.
- Cleanup: `delete` also removes the automation's state entry.
- Tests already exist in `automations.storage.service.test.ts`, for example "a recipe-file lastFiredAt seeds the state on init and survives a rewrite". `docs/api/automations.md:293` documents the file.
- Still left: the committed recipe JSONs in zibby-recipes still carry the old `lastFiredAt` values, which are ignored and migrated once. That cleanup is in the other repo (see Out of scope).
- The zibby-recipes checkout is dirty today because of `enabled` flips in `zibbyos/automations/*.json`, not `lastFiredAt`. `enabled` is operator config, so it stays in the recipe.

## Rulings

- Ruling: item 34 gets no new code, only a re-run of its existing tests in Task 2 — every part of the item that lives in ZibbyOS is already in the code and tested — cost if wrong: a gap stays hidden, though the tests listed above would catch the main ones.
- Ruling: the detail toggle saves straight away (its own PATCH `{ enabled }`) and is not part of the Save draft — this matches the card, and the page's Save covers the schedule and text only — cost if wrong: an operator expecting to stage the change has to flip it back. It is cheap and reversible.
- Ruling: remove `enabled: automation.enabled` from the task automation's `taskBody` — otherwise a toggle refetches `automation.enabled` and the Save baseline shows "unsaved" for a change that is already saved. The server PATCH is partial, so leaving it out keeps the stored value — cost if wrong: none, because the server merges the patch over the existing record.
- Ruling: the toggle goes in the `status` slot (header aside), as the label and `Toggle` that replace the status text next to the `StatusDot`. It does not go in the top-right actions — the card shows it as status too, and top-right is for actions (one interaction grammar) — cost if wrong: it is in a different place than the operator expected, which is a cosmetic fix.
- Ruling: lock the toggle (`disabled`) when `!isCompanyArmed(automation.companyId, machineConfig)`, using `useMachineConfigQuery` from `../machine` as `Screen.tsx` does — this matches the card's `otherMachine` lock — cost if wrong: the operator could arm an automation on a machine that is not allowed to run it.
- Ruling: the toggle is shown for system automations as well — `AutomationSystemRow` has one, and the server allows `enabled` on system automations — cost if wrong: none.

## Review Focus

1. Task automation: flip the toggle, then make no other edit. The save indicator must not show "unsaved" (Task 1 test "toggling does not dirty the Save draft").
2. Unarmed company (`companyId` not in `machineConfig.companies`): the toggle is disabled (Task 1 test).
3. System automation: the toggle is shown and sends only `{ enabled }`, never `trigger` (Task 1 test).
4. Disabled automation: the toggle is unchecked, the label reads "vypnuto", and clicking it sends `enabled: true` (Task 1 test).
5. The toggle click must not also fire Save or Run. The assertion is `hooks.update` called once, with only `{ enabled }` (covered by the Task 1 toggle tests).

---

### Task 1: Enable toggle on the automation detail page

**Files:**

- Modify: `apps/web/features/automations/DetailScreen.tsx`. Changes: the `status` prop (currently about lines 300-309), the `taskBody` (drop `enabled`), the test-id enum, and new imports of `Toggle`, `isCompanyArmed` and `useMachineConfigQuery`.
- Test: `apps/web/features/automations/DetailScreen.test.tsx`

**Interfaces:**

- Consumes: `useUpdateAutomationMutation()` (`mutate({ params: { id }, body: { enabled } })`), `useMachineConfigQuery()` from `../machine` (`{ data: machineConfig }`), `isCompanyArmed(companyId, config): boolean` from `@zibby/contracts`, and `Toggle` from `@zibby/design-system` (props `checked`, `disabled`, `label`, `onChange`, `size`, `data-testid`).
- Produces: `AutomationDetailScreenTestId.Toggle = "automation-detail-toggle"`.

- [ ] **Step 1: Write the failing tests** in `DetailScreen.test.tsx`

Add `vi.mock("../machine", () => ({ useMachineConfigQuery: () => hooks.machine }))` and add `machine: { data: undefined as unknown }` to the hoisted `hooks`, reset in `beforeEach`. Then add:

```ts
describe("enable toggle (todo-35)", () => {
  it("toggles a task automation off with its own PATCH { enabled } only", async () => {
    hooks.automation = { ...hooks.automation, data: taskAutomation };
    render(<DetailScreen automationId="check-prs" />);
    const toggle = screen.getByTestId(AutomationDetailScreenTestId.Toggle);
    expect(toggle).toBeChecked();
    expect(screen.getByText("aktivní")).toBeInTheDocument();
    await userEvent.click(toggle);
    expect(hooks.update).toHaveBeenCalledTimes(1);
    expect(hooks.update.mock.calls[0]![0]).toEqual({ params: { id: "check-prs" }, body: { enabled: false } });
  });

  it("a disabled automation shows vypnuto and toggles on", async () => {
    hooks.automation = { ...hooks.automation, data: { ...taskAutomation, enabled: false } };
    render(<DetailScreen automationId="check-prs" />);
    expect(screen.getByTestId(AutomationDetailScreenTestId.Toggle)).not.toBeChecked();
    expect(screen.getByText("vypnuto")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId(AutomationDetailScreenTestId.Toggle));
    expect(hooks.update.mock.calls[0]![0].body).toEqual({ enabled: true });
  });

  it("a system automation can be toggled too — body carries enabled only", async () => {
    hooks.automation = { ...hooks.automation, data: systemAutomation };
    render(<DetailScreen automationId="memory-distill" />);
    await userEvent.click(screen.getByTestId(AutomationDetailScreenTestId.Toggle));
    expect(Object.keys(hooks.update.mock.calls[0]![0].body)).toEqual(["enabled"]);
  });

  it("locks the toggle for an automation of a company not armed on this machine", () => {
    hooks.automation = { ...hooks.automation, data: { ...taskAutomation, companyId: "acme" } };
    hooks.machine = { data: { companies: ["other"] } };
    render(<DetailScreen automationId="check-prs" />);
    expect(screen.getByTestId(AutomationDetailScreenTestId.Toggle)).toBeDisabled();
  });

  it("toggling does not dirty the Save draft (enabled is not in the task body)", async () => {
    const { rerender } = render(<DetailScreen automationId="check-prs" />); // data: taskAutomation
    hooks.automation = { ...hooks.automation, data: { ...taskAutomation, enabled: false } };
    rerender(<NewTaskProvider><DetailScreen automationId="check-prs" /></NewTaskProvider>);
    expect(screen.queryByTestId(DetailLayoutTestId.SaveState)).not.toBeInTheDocument();
  });
});
```

Also update the existing test "Save persists the edited Markdown, keeping target + attachmentSetId…". Change `expect(call.body.enabled).toBe(true)` to `expect(call.body).not.toHaveProperty("enabled")`.

If the `Toggle` DS primitive does not render a checkbox/switch role that `toBeChecked` understands, assert on `aria-checked` instead. Read `libs/design-system/src/components/Toggle/` first and use whatever attribute `AutomationCard.test.tsx` already relies on.

- [ ] **Step 2: Run the tests and check they fail**

Run: `pnpm exec vitest run apps/web/features/automations/DetailScreen.test.tsx --project web`
Expected: the new tests FAIL because `automation-detail-toggle` is not found, and the updated Markdown-save test fails because the body still has `enabled`.

- [ ] **Step 3: Implement the change in `DetailScreen.tsx`**

- Add `Toggle = "automation-detail-toggle"` to `AutomationDetailScreenTestId`.
- In `AutomationEditor`, add `const { data: machineConfig } = useMachineConfigQuery();` and `const otherMachine = !isCompanyArmed(automation.companyId, machineConfig);`.
- Remove `enabled: automation.enabled` from `taskBody`.
- In `status`, keep the `StatusDot` (tone `done`/`idle`). Replace the status `Typography` text with `{automation.enabled ? t("active") : t("off")}`. After it, add `<Toggle checked={automation.enabled} data-testid={AutomationDetailScreenTestId.Toggle} disabled={otherMachine} label={t("toggleLabel", { name })} onChange={() => updateAutomation.mutate({ params: { id: automation.id }, body: { enabled: !automation.enabled } })} size="md" />`.
- Update the component JSDoc: the enable toggle sits in the status slot, is independent of Save and saves straight away.
- If `tk("registries.status.enabled"/"disabled")` has no other use in the file, drop it.

- [ ] **Step 4: Run the tests and check they pass**

Run: `pnpm exec vitest run apps/web/features/automations/DetailScreen.test.tsx --project web`
Expected: PASS (all tests, including the old ones).

- [ ] **Step 5: Validate the changed files**

Run: `pnpm exec prettier --write apps/web/features/automations/DetailScreen.tsx apps/web/features/automations/DetailScreen.test.tsx && pnpm exec eslint --fix apps/web/features/automations/DetailScreen.tsx apps/web/features/automations/DetailScreen.test.tsx`
Expected: no errors. In particular there is no `react/forbid-dom-props` error and no unused imports.

- [ ] **Step 6: Commit**

```bash
git add apps/web/features/automations/DetailScreen.tsx apps/web/features/automations/DetailScreen.test.tsx
git commit -m "feat(web): enable toggle on the automation detail page (todo-35)"
```

### Task 2: Check TODO 34 and hand off

**Files:** none are changed.

- [ ] **Step 1: Re-run the lastFiredAt state-file tests**

Run: `pnpm exec vitest run apps/api/src/automations/automations.storage.service.test.ts apps/api/src/automations/scheduler.service.test.ts --project api`
Expected: PASS. This includes "a recipe-file lastFiredAt seeds the state on init and survives a rewrite".

- [ ] **Step 2: Run the handoff checks for the web project**

Run: `pnpm exec vitest run apps/web/features/automations --project web` and `pnpm check:types`
Expected: PASS and 0 type errors.

- [ ] **Step 3: Update the graph**

Run: `graphify update .`

## Out of scope

- **zibby-recipes repo cleanup** (`~/Documents/AI/ZibbyOS/recipes`): remove the old `lastFiredAt` key from the committed `zibbyos/automations/*.json`. At least 10 files still have it, for example `memory-distill.json`, `morning-briefing.json` and `security-scan.json`. This is a separate repo and PR. It is safe whenever it lands: ZibbyOS ignores and migrates the field, and the next write of any recipe drops it. ZibbyOS must have booted once with the migration before the old values are removed, or they are lost.
- The uncommitted `enabled` flips in the recipes checkout (`cesnet-speedtest-hourly.json`, `instagram-contest-stories.json`) are operator config. Whether to commit them is the operator's decision.
- `apps/api/scripts/seed.mjs` still seeds `lastFiredAt` into demo recipe objects. This is harmless because the store strips it on write and migrates it, so it is left alone.
