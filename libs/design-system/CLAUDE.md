# Design system — testing

Every DS component declares a `<Component>TestId` enum naming its important parts and wires
`data-testid` onto them. Tests select elements via `getByTestId` (the primary selector) — not
`querySelector`/`firstChild`/role/text queries. Roles and ARIA are kept only as **assertions**
(`toHaveRole` / `toHaveAccessibleName` / `toHaveAttribute`); a test-id migration changes the
selector, never the assertion set. See the design-system SKILL.md _Testid enum_ and _Tests_ sections.
