# Chat side panels fill the slot — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The chat overlay's side panels (run/Bridge detail, web, file, page) fill the full slot height so their content is visible.

**Architecture:** Give DS `Stack` a `fill` prop (`height: 100%`) and `CodeBlock` a `maxHeight="none"` option; the four panels' column `Stack` uses `fill`, the text file view uses `maxHeight="none"`.

**Tech Stack:** React 19, DS (`libs/design-system`), vitest + Testing Library.

**Spec:** `docs/superpowers/specs/todo-44-run-detail-in-chat-side-panel.md`

## Global Constraints

- No inline `style={{…}}` on DOM elements in `apps/web` (`react/forbid-dom-props`); compose from DS props.
- DS tests select via `<Component>TestId` + `getByTestId`.
- DS stays i18n-agnostic; no new strings.
- Run DS tests from `libs/design-system` with `pnpm exec vitest run <path>`, web component tests with `--project web-components`.

## Review Focus

- A panel in `full` mode (side slot takes the whole overlay) must still fill the height — same `fill` path, no extra code.
- Markdown / image / "other" file bodies must still scroll inside the body (`overflow="auto"` on the body Container stays).
- `CodeBlock` default (`md`) and other heights must be unchanged for every existing caller.
- `Stack` without `fill` must not get a `height` style (no layout change anywhere else).

---

### Task 1: `fill` on Stack, `none` on CodeBlock, applied to the four panels

**Files:**

- Modify: `libs/design-system/src/components/Stack/Stack.tsx` (+ `Stack.test.tsx`)
- Modify: `libs/design-system/src/components/CodeBlock/CodeBlock.tsx` (+ `CodeBlock.test.tsx`)
- Modify: `apps/web/features/zibby/ZibbyDetailPanel.tsx`, `ZibbyWebPanel.tsx`, `ZibbyFilePanel.tsx`, `ZibbyPagePanel.tsx`

**Interfaces:**

- Produces: `StackProps.fill?: boolean` — `true` sets `height: "100%"`, otherwise no `height` style. JSDoc: "`height: 100%` — fills a parent of definite height (side panels)."
- Produces: `CodeBlockHeight` gains `"none"` → no max-height class (the parent scrolls).

- [ ] **Step 1: Failing tests**

In `Stack.test.tsx`:

```tsx
it("fills its parent's height only with fill", () => {
  const { rerender } = render(<Stack>x</Stack>);
  expect(screen.getByTestId(StackTestId.Root).style.height).toBe("");
  rerender(<Stack fill>x</Stack>);
  expect(screen.getByTestId(StackTestId.Root).style.height).toBe("100%");
});
```

In `CodeBlock.test.tsx`:

```tsx
it("drops the max height with maxHeight none", () => {
  const { rerender } = render(<CodeBlock text="x" />);
  expect(screen.getByTestId(CodeBlockTestId.Root).className).toMatch(/max-h-/);
  rerender(<CodeBlock maxHeight="none" text="x" />);
  expect(screen.getByTestId(CodeBlockTestId.Root).className).not.toMatch(/max-h-/);
});
```

- [ ] **Step 2: Run, expect FAIL** — `(cd libs/design-system && pnpm exec vitest run src/components/Stack src/components/CodeBlock)`

- [ ] **Step 3: Implement** the two DS props (Stack: `height: fill ? "100%" : undefined` in `computedStyle`, before `...style`; CodeBlock: `none: ""` in `maxHeightClass`).

- [ ] **Step 4: Apply** — in each of the four panels change the root column `<Stack direction="col" gap="0">` to `<Stack direction="col" fill gap="0">`. In `ZibbyFilePanel.tsx`'s `FileText`, `CodeBlock maxHeight="viewport"` → `maxHeight="none"`.

- [ ] **Step 5: Run, expect PASS** — the DS tests above, plus `pnpm exec vitest run apps/web/features/zibby --project web-components`.

- [ ] **Step 6: prettier + eslint** the changed files; **commit** `fix(chat): side panels fill the slot height (todo #44)`.
