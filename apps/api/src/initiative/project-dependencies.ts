import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Injectable } from "@nestjs/common";
import { ProjectLocalService } from "../projects/project-local.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { safeJson } from "../shared/file-storage";

/** One direct dependency of one project. */
export interface ProjectDependency {
  projectId: string;
  name: string;
  version: string;
}

/** An npm package name we send to OSV (scoped allowed). */
export const NPM_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SEMVER = /^\d+\.\d+\.\d+[0-9A-Za-z.+-]{0,40}$/;

/**
 * The version to ask OSV about: the installed one (`node_modules/<name>/package.json`, cheap and
 * exact) when present, else the declared range's minimum (`^1.2.3` → `1.2.3`). Local and alias
 * specs (`workspace:`, `file:`, `link:`, git/URL, `npm:`) and anything unparsable are skipped.
 */
export function versionOf(spec: string, installed: string | undefined): string | null {
  if (installed && SEMVER.test(installed)) return installed;
  if (/^(workspace|file|link|git|github|http|https|npm):|\//.test(spec)) return null;
  const m = /^[\s^~>=v]*(\d+\.\d+\.\d+)/.exec(spec);
  return m?.[1] ?? null;
}

/**
 * The direct dependencies (`dependencies` + `devDependencies` of the root `package.json`) of every
 * registered project that is present on this machine. Read-only: nothing is cloned. A project that
 * cannot be read contributes nothing.
 */
@Injectable()
export class ProjectDependencies {
  constructor(
    private readonly projects: ProjectsStorageService,
    private readonly local: ProjectLocalService,
  ) {}

  async list(): Promise<ProjectDependency[]> {
    const out: ProjectDependency[] = [];
    for (const project of await this.projects.list()) {
      const dir = (await this.local.resolve(project).catch(() => null))?.resolvedPath;
      if (dir) out.push(...(await readDependencies(project.id, dir)));
    }
    return out;
  }
}

/** Parse one project's root `package.json`; `[]` when it is missing or not JSON. */
export async function readDependencies(
  projectId: string,
  dir: string,
): Promise<ProjectDependency[]> {
  const pkg = safeJson(await fs.readFile(path.join(dir, "package.json"), "utf8").catch(() => ""));
  if (!pkg || typeof pkg !== "object") return [];
  const out: ProjectDependency[] = [];
  for (const field of ["dependencies", "devDependencies"] as const) {
    const deps = (pkg as Record<string, unknown>)[field];
    if (!deps || typeof deps !== "object") continue;
    for (const [name, spec] of Object.entries(deps)) {
      if (!NPM_NAME.test(name) || typeof spec !== "string") continue;
      const installed = safeJson(
        await fs
          .readFile(path.join(dir, "node_modules", name, "package.json"), "utf8")
          .catch(() => ""),
      );
      const v =
        installed && typeof installed === "object"
          ? (installed as { version?: unknown }).version
          : undefined;
      const version = versionOf(spec, typeof v === "string" ? v : undefined);
      if (version) out.push({ projectId, name, version });
    }
  }
  return out;
}
