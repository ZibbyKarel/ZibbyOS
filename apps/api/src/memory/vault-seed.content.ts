import type { CreateNoteInput, Department } from "@zibby/contracts";
import { PERSONAL_DEPARTMENT, departmentShelfId } from "./department-shelf";

/** The root MOC body — a `Oddělení` section linking every shelf (F4a id scheme). */
function zibbyIndexBody(departments: readonly Department[]): string {
  const rows = departments.map((s) => `- [[${departmentShelfId(s.id)}]] — ${s.mandate}`).join("\n");
  return `Map of content for the ZIBBY vault — the entry point for retrieval.
Index-first, not vector search: descriptive notes joined by \`[[wiki-links]]\`.

## Oddělení

${rows}

## Projects

_Project memory notes accumulate here as runs record what they learned._
`;
}

/** A department shelf body — content generated straight from the registry (single
 * source of truth, no duplicated prose). */
function shelfBody(department: Department): string {
  return `${department.name} — ${department.tagline}. ${department.mandate}

## Poznatky

[[zibby-index]]
`;
}

/**
 * The fresh-install seed set (F4c): the root MOC (owned by
 * Knowledge, linking every shelf), and one flat shelf per registry department
 * (`department-<id>-moc`, F4a's id scheme). Pure — no I/O, easy to test; the
 * caller (`VaultSeedService`) decides WHEN to write these (empty vault only).
 */
export function composeSeedNotes(departments: readonly Department[]): CreateNoteInput[] {
  const zibbyIndex: CreateNoteInput = {
    id: "zibby-index",
    tier: "knowledge",
    title: "ZIBBY Index",
    body: zibbyIndexBody(departments),
    frontmatter: { department: "knw", domain: "work" },
  };
  const shelves: CreateNoteInput[] = departments.map((department) => ({
    id: departmentShelfId(department.id),
    tier: "knowledge",
    title: `${department.name} — polička`,
    body: shelfBody(department),
    type: "fact",
    tags: ["department", department.id, "moc"],
    // Marked, so a link in a project note and recall reach it too (`run-wall.ts`).
    frontmatter: {
      department: department.id,
      domain: department.id === PERSONAL_DEPARTMENT ? "personal" : "work",
    },
  }));
  return [zibbyIndex, ...shelves];
}
