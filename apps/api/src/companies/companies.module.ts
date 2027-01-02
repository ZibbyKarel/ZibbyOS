import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { recipesDir } from "../shared/data-dir";
import { CompaniesController } from "./companies.controller";
import { COMPANIES_DIR, CompaniesStorageService } from "./companies.storage.service";

/** The companies registry: `<recipes>/zibbyos/companies`. */
export function resolveCompaniesDir(): string {
  return recipesDir("companies");
}

@Module({
  // The operator token for raising a company's default caps; a leaf module, no cycle.
  imports: [ApprovalsModule],
  controllers: [CompaniesController],
  providers: [{ provide: COMPANIES_DIR, useFactory: resolveCompaniesDir }, CompaniesStorageService],
  exports: [CompaniesStorageService],
})
export class CompaniesModule {}
