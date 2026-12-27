import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import type { Project } from "@zibby/contracts";
import matter from "gray-matter";
import { ensureDir, writeFileAtomic } from "../shared/file-storage";
import { VAULT_DIR } from "../memory/vault.service";
import { withPathLock } from "../shared/file-storage/file-lock";

/** The frontmatter keys the mirror owns; every other key is the operator's. */
const GENERATED_KEYS = ["title", "type", "id", "project", "path", "desc", "category"];
const TEAM_HEADER = "| Name | Role | VIP |";

/**
 * Mirrors project profiles into the vault as human-readable Markdown notes so
 * agents can ground on project context. Writes are fire-and-forget side effects
 * of project mutations — failures are swallowed so the registry op always wins.
 */
@Injectable()
export class ProjectVaultService {
  private readonly projectsDir: string;

  constructor(@Inject(VAULT_DIR) vaultDir: string) {
    this.projectsDir = path.join(vaultDir, "projects");
  }

  /** `before` is the profile the note was generated from: it tells its team rows from the operator's. */
  async write(project: Project, before?: Project): Promise<void> {
    try {
      // The vault's lock for this note: a finishing run appends lessons to the same file.
      await withPathLock(`moc:${project.id}`, async () => {
        const existing =
          (await readIfExists(this.noteFile(project.id))) ??
          (await readIfExists(this.legacyFile(project.id)));
        await ensureDir(path.join(this.projectsDir, project.id));
        // A note that does not parse throws here and stays as it is.
        await writeFileAtomic(this.noteFile(project.id), serialize(project, existing, before));
        // Migrate on write: a legacy flat note would otherwise duplicate the note id.
        await fs.unlink(this.legacyFile(project.id)).catch(() => undefined);
      });
    } catch {
      // Vault write is a best-effort mirror; never fail the registry op.
    }
  }

  /** Removes only the profile note; the folder (TODO.md etc.) is the operator's. */
  async remove(id: string): Promise<void> {
    for (const file of [this.noteFile(id), this.legacyFile(id)]) {
      await fs.unlink(file).catch(() => undefined); // missing file is fine
    }
  }

  /** Folder layout: `projects/<id>/<id>.md`. */
  private noteFile(id: string): string {
    return path.join(this.projectsDir, id, `${id}.md`);
  }

  /** Legacy flat layout: `projects/<id>.md` (read-fallback / cleaned up on write). */
  private legacyFile(id: string): string {
    return path.join(this.projectsDir, `${id}.md`);
  }
}

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Rows compared by their cells: Obsidian pads a table when it saves it. */
const sameRow = (a: string, b: string): boolean => {
  const cells = (row: string): string =>
    row
      .split("|")
      .map((c) => c.trim())
      .join("|");
  return cells(a) === cells(b);
};

/** The generated team rows, one per person: `stripGenerated` reads the table line by line. */
function teamRows(project: Project | undefined): string[] {
  const cell = (s: string): string => s.replace(/\s+/g, " ");
  return (project?.identity?.people ?? []).map(
    (p) => `| ${cell(p.name)} | ${cell(p.role)} | ${p.vip ? "✓" : ""} |`,
  );
}

/**
 * `content` without the generated block at its top: the title (`titles`: how it may read), the
 * old `desc` quote and the team table. Team rows not in `generated` are the operator's and come
 * back in `rows`; everything after the block is returned untouched.
 */
function stripGenerated(
  content: string,
  titles: unknown[],
  desc: unknown,
  generated: string[],
): { rest: string; rows: string[] } {
  const lines = content.split("\n");
  const line = (i: number): string | undefined => lines[i]?.trimEnd();
  const skipBlank = (i: number): number => {
    while (line(i) === "") i++;
    return i;
  };
  let at = skipBlank(0);
  if (titles.some((t) => line(at) === `# ${String(t)}`.trimEnd())) at = skipBlank(at + 1);
  if (typeof desc === "string" && desc) {
    let i = at;
    const quote = `> ${desc}`.split("\n").map((l) => l.trimEnd());
    const matches = quote.filter(Boolean).every((q) => {
      i = skipBlank(i);
      return line(i++) === q;
    });
    if (matches) at = skipBlank(i);
  }
  const rows: string[] = [];
  if (line(at) === "## Team") {
    let i = skipBlank(at + 1);
    if (sameRow(line(i) ?? "", TEAM_HEADER)) {
      for (i++; line(i)?.startsWith("|"); i++) {
        const row = line(i) ?? "";
        if (!/^[|\s:-]+$/.test(row) && !generated.some((g) => sameRow(g, row))) rows.push(row);
      }
      at = skipBlank(i);
    }
  }
  return { rest: lines.slice(at).join("\n"), rows };
}

/** The note for `project`, keeping what `existing` holds beyond the generated parts. */
function serialize(project: Project, existing: string | null, before?: Project): string {
  // Options turn gray-matter's cache off: it would hand back a half-parsed broken file.
  const crlf = existing?.includes("\r\n") ?? false;
  const old = existing === null ? null : matter(existing.replace(/\r\n/g, "\n"), {});
  const data = (old?.data ?? {}) as Record<string, unknown>;
  const kept = Object.entries(data).filter(([key]) => !GENERATED_KEYS.includes(key));
  const generatedRows = teamRows(project);
  const { rest, rows } = stripGenerated(old?.content ?? "", [data.title, project.name], data.desc, [
    ...generatedRows,
    ...teamRows(before),
  ]);
  const frontmatter: Record<string, unknown> = {
    title: project.name,
    type: "project",
    id: project.id,
    // M7: explicit ownership tag — scopes the profile note to its project so
    // grounding's isolation filter (`ownerProjectOf`) never leaks it to another.
    project: project.id,
    ...(project.path ? { path: project.path } : {}),
    ...(project.desc ? { desc: project.desc } : {}),
    ...(project.category ? { category: project.category } : {}),
  };

  const lines: string[] = [`# ${project.name}`, ""];
  if (project.desc) lines.push(`> ${project.desc}`, "");

  // Phase 70 DEFERRED: this grounding-note mirror renders the project's own raw
  // `identity.people` — NOT the
  // company-merged effective roster. `serialize`/`write` are synchronous
  // fire-and-forget side effects of a plain project mutation, so resolving the
  // company here would mean threading an async company lookup through every
  // `ProjectVaultService.write` call site for a document that's advisory grounding
  // text, not a decision-making read path (unlike the budget guard / channel
  // triage VIP check / integrations listing, which Phase 70 does route through
  // `ResolvedProjectService`). Revisit alongside Phase 71/72's web-side effective
  // vs. raw distinction, which needs the same "make this async" shape anyway.
  const team = [...generatedRows, ...rows];
  if (team.length > 0) {
    lines.push("## Team", "");
    lines.push(TEAM_HEADER);
    lines.push("|------|------|-----|");
    lines.push(...team, "");
  }

  const generated = lines.join("\n");
  const body = rest ? `${generated}\n${rest}` : generated;
  const note = matter
    .stringify(body, { ...frontmatter, ...Object.fromEntries(kept) })
    // YAML reads `created: 2026-12-01` as a date and would write it back with a time.
    .replace(/^---\n[\s\S]*?\n---\n/, (fm) =>
      fm.replace(/^(\s*[^\s:]+: \d{4}-\d{2}-\d{2})T00:00:00\.000Z$/gm, "$1"),
    );
  return crlf ? note.replace(/\n/g, "\r\n") : note;
}
