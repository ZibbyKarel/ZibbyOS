import { promises as fs } from "node:fs";
import * as path from "node:path";
import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  type Company,
  CompanySchema,
  type CreateCompanyInput,
  RoadmapDefaultsSchema,
  type UpdateCompanyInput,
} from "@zibby/contracts";
import { backfillPersonIds } from "../shared/backfill-person-ids";
import {
  AvatarAssetStore,
  ensureDir,
  isErrnoException,
  safeJson,
  searchByText,
  writeFileAtomic,
} from "../shared/file-storage";
import {
  type MachineState,
  companiesStateFile,
  mutateMachineState,
  readMachineState,
} from "../shared/machine-state";
import { CompanyConflictError, CompanyNotFoundError } from "./companies.errors";

/** DI token carrying the absolute path of the directory that holds the registry. */
export const COMPANIES_DIR = "COMPANIES_DIR";

/** DI token for this machine's settings (`<data>/companies-state.json`). */
export const COMPANIES_STATE_FILE = "COMPANIES_STATE_FILE";

/** Manifest file holding the company registry. */
const MANIFEST_FILE = "_companies.json";

/**
 * File-backed persistence for the company registry: a single JSON manifest
 * (`_companies.json`) in a configurable data directory — mirrors
 * `ProjectsStorageService` verbatim (Phase 69). A fresh install starts empty;
 * the manifest is created on the first `create`. The list is kept sorted by
 * id so callers get a stable order. Deleting a company that still has
 * projects pointing at it via `companyId` is allowed (no cascade) — the
 * dangling reference is resolved to "no company" at read time (Phase 70).
 * `roadmapDefaults` is this machine's state, never read from or written to the manifest.
 */
@Injectable()
export class CompaniesStorageService {
  private readonly dir: string;
  private readonly file: string;
  /** Externalizes uploaded `data:image/*` logos to `<dir>/assets/` (todo #21). */
  private readonly logoAssets: AvatarAssetStore;

  private readonly stateFile: string;

  constructor(
    @Inject(COMPANIES_DIR) dir: string,
    @Optional() @Inject(COMPANIES_STATE_FILE) stateFile?: string,
  ) {
    this.stateFile = path.resolve(stateFile ?? companiesStateFile());
    this.dir = path.resolve(dir);
    this.file = path.join(this.dir, MANIFEST_FILE);
    this.logoAssets = new AvatarAssetStore(this.dir);
  }

  async list(): Promise<Company[]> {
    const raw = await fs.readFile(this.file, "utf8").catch(() => null);
    if (raw === null) return [];
    const parsed = safeJson(raw);
    if (!Array.isArray(parsed)) return [];
    const state = await readMachineState(this.stateFile);
    // Drop entries that no longer match the schema rather than failing the whole
    // listing (mirrors how the entity/category listings skip corrupt records).
    return parsed
      .flatMap((entry) => {
        const result = CompanySchema.safeParse(this.logoAssets.inlineEntryLogo(entry));
        return result.success ? [result.data] : [];
      })
      .map(backfillCompanyPersonIds)
      .map((company) => withMachineSettings(company, state))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async get(id: string): Promise<Company> {
    const company = (await this.list()).find((c) => c.id === id);
    if (!company) throw new CompanyNotFoundError(id);
    return company;
  }

  /**
   * {@link get} for callers that enforce limits: an unreadable or corrupt manifest (or
   * entry) throws instead of reading as "no such company".
   */
  async getStrict(id: string): Promise<Company> {
    const raw = await fs.readFile(this.file, "utf8").catch((error: unknown) => {
      if (isErrnoException(error) && error.code === "ENOENT") return "[]";
      throw error;
    });
    const parsed = safeJson(raw);
    if (!Array.isArray(parsed)) throw new Error(`corrupt manifest: ${this.file}`);
    const entry = (parsed as ({ id?: unknown } | null)[]).find((e) => e?.id === id);
    if (!entry) throw new CompanyNotFoundError(id);
    const company = CompanySchema.parse(this.logoAssets.inlineEntryLogo(entry));
    return withMachineSettings(company, await readMachineState(this.stateFile));
  }

  /** Free-text search over the registry by id, name and desc. */
  async search(query: string): Promise<Company[]> {
    return searchByText(await this.list(), query, (c) => [c.id, c.name, c.desc]);
  }

  async create(input: CreateCompanyInput): Promise<Company> {
    const companies = await this.list();
    if (companies.some((c) => c.id === input.id)) {
      throw new CompanyConflictError(input.id);
    }
    const company = CompanySchema.parse(input);
    await this.writeAtomic([...companies, company]);
    await this.setRoadmapDefaults(company.id, company.roadmapDefaults);
    return company;
  }

  async update(id: string, patch: UpdateCompanyInput): Promise<Company> {
    const companies = await this.list();
    const existing = companies.find((c) => c.id === id);
    if (!existing) throw new CompanyNotFoundError(id);
    // `logo: null` clears the logo; an absent key leaves it alone.
    const { logo, ...rest } = patch;
    const merged = CompanySchema.parse({
      ...existing,
      ...rest,
      ...("logo" in patch ? { logo: logo === null ? undefined : logo } : {}),
      id: existing.id,
    });
    // A patch of machine settings only leaves the manifest untouched.
    if (Object.keys(patch).some((key) => key !== "roadmapDefaults")) {
      await this.writeAtomic(companies.map((c) => (c.id === id ? merged : c)));
    }
    if (patch.roadmapDefaults !== undefined) {
      await this.setRoadmapDefaults(id, patch.roadmapDefaults);
    }
    return merged;
  }

  async delete(id: string): Promise<void> {
    const companies = await this.list();
    if (!companies.some((c) => c.id === id)) {
      throw new CompanyNotFoundError(id);
    }
    await this.writeAtomic(companies.filter((c) => c.id !== id));
    await this.logoAssets.remove(id);
    await this.setRoadmapDefaults(id, undefined);
  }

  private async setRoadmapDefaults(id: string, value: Company["roadmapDefaults"]): Promise<void> {
    await mutateMachineState(this.stateFile, (state) => {
      if (value === undefined) return id in state ? delete state[id] : false;
      state[id] = { ...state[id], roadmapDefaults: value };
      return true;
    });
  }

  /** Write via a temp file + atomic rename so a crash can't leave a torn manifest. */
  private async writeAtomic(companies: Company[]): Promise<void> {
    await ensureDir(this.dir);
    const persisted = await Promise.all(
      companies.map(async (entry) => {
        const company = withoutMachineSettings(entry);
        const ref =
          typeof company.logo === "string"
            ? await this.logoAssets.externalize(company.id, company.logo)
            : null;
        if (ref !== null) return { ...company, logo: ref };
        await this.logoAssets.remove(company.id); // cleared, or a bundled `/`-path
        return company;
      }),
    );
    await writeFileAtomic(this.file, `${JSON.stringify(persisted, null, 2)}\n`);
  }
}

function withoutMachineSettings(company: Company): Company {
  const definition = { ...company };
  delete definition.roadmapDefaults;
  return definition;
}

/** Replace whatever the manifest says about machine settings with this machine's state. */
function withMachineSettings(company: Company, state: MachineState): Company {
  const definition = withoutMachineSettings(company);
  const roadmapDefaults = RoadmapDefaultsSchema.safeParse(state[company.id]?.roadmapDefaults).data;
  return roadmapDefaults ? { ...definition, roadmapDefaults } : definition;
}

/**
 * Backfill missing `people[].id`s (Phase 69 migration decision — see
 * `ProjectPersonSchema`'s doc comment in `libs/contracts`). Returns the same
 * `company` reference when there is no roster or nothing to backfill.
 */
function backfillCompanyPersonIds(company: Company): Company {
  if (!company.people) return company;
  const backfilled = backfillPersonIds(company.people);
  if (backfilled === company.people) return company;
  return { ...company, people: backfilled };
}
