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

  async write(project: Project): Promise<void> {
    try {
      // The vault's lock for this note: a finishing run appends lessons to the same file.
      await withPathLock(`moc:${project.id}`, async () => {
        const existing =
          (await readIfExists(this.noteFile(project.id))) ??
          (await readIfExists(this.legacyFile(project.id)));
        await ensureDir(path.join(this.projectsDir, project.id));
        // A note that does not parse throws here and stays as it is.
        await writeFileAtomic(this.noteFile(project.id), serialize(project, existing));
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

/**
 * `content` without the generated block at its top: the `# ` title, the old `desc` quote and
 * the team table. Everything after them is returned untouched.
 */
function stripGenerated(content: string, desc: unknown): string {
  const lines = content.split("\n");
  const line = (i: number): string | undefined => lines[i]?.trimEnd();
  const skipBlank = (i: number): number => {
    while (line(i) === "") i++;
    return i;
  };
  let at = skipBlank(0);
  if (line(at)?.startsWith("# ")) at = skipBlank(at + 1);
  if (typeof desc === "string" && desc) {
    let i = at;
    const quote = `> ${desc}`.split("\n").map((l) => l.trimEnd());
    const matches = quote.filter(Boolean).every((q) => {
      i = skipBlank(i);
      return line(i++) === q;
    });
    if (matches) at = skipBlank(i);
  }
  if (line(at) === "## Team") {
    let i = skipBlank(at + 1);
    if (line(i) === TEAM_HEADER) {
      while (line(i)?.startsWith("|")) i++;
      at = skipBlank(i);
    }
  }
  return lines.slice(at).join("\n");
}

/** The note for `project`, keeping what `existing` holds beyond the generated parts. */
function serialize(project: Project, existing: string | null): string {
  // Options turn gray-matter's cache off: it would hand back a half-parsed broken file.
  const old = existing === null ? null : matter(existing, {});
  const kept = Object.entries(old?.data ?? {}).filter(([key]) => !GENERATED_KEYS.includes(key));
  const rest = old ? stripGenerated(old.content, (old.data as Record<string, unknown>).desc) : "";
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
  const people = project.identity?.people ?? [];
  if (people.length > 0) {
    lines.push("## Team", "");
    lines.push(TEAM_HEADER);
    lines.push("|------|------|-----|");
    for (const person of people) {
      // One row per person: `stripGenerated` removes the table line by line.
      const cell = (s: string): string => s.replace(/\s+/g, " ");
      lines.push(`| ${cell(person.name)} | ${cell(person.role)} | ${person.vip ? "✓" : ""} |`);
    }
    lines.push("");
  }

  const generated = lines.join("\n");
  const body = rest ? `${generated}\n${rest}` : generated;
  return matter.stringify(body, { ...frontmatter, ...Object.fromEntries(kept) });
}
