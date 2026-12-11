import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { recipesDir } from "../shared/data-dir";
import { CompaniesController } from "./companies.controller";
import { COMPANIES_DIR, CompaniesStorageService } from "./companies.storage.service";

/**
 * Default registry directory when `COMPANIES_DIR` is not set. Anchored to the
 * api app's own `apps/api/data/companies` (gitignored) via this file's
 * location rather than the process cwd (same rationale as
 * `resolveProjectsDir`), so dev and the test runner resolve to the same place.
 */
export function resolveCompaniesDir(): string {
  return process.env.COMPANIES_DIR ?? recipesDir("companies");
}

@Module({
  // The operator token for raising a company's default caps; a leaf module, no cycle.
  imports: [ApprovalsModule],
  controllers: [CompaniesController],
  providers: [{ provide: COMPANIES_DIR, useFactory: resolveCompaniesDir }, CompaniesStorageService],
  exports: [CompaniesStorageService],
})
export class CompaniesModule {}
