import type { Company } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { activeCompanyView } from "./activeCompany";

const acme = { id: "acme", name: "Acme" } as Company;
const beta = { id: "beta", name: "Beta" } as Company;
const companies = [acme, beta];

describe("activeCompanyView", () => {
  it("reads a missing or empty list as all companies", () => {
    expect(activeCompanyView(companies, undefined)).toEqual({ kind: "all" });
    expect(activeCompanyView(companies, [])).toEqual({ kind: "all" });
  });

  it("names the one active company", () => {
    expect(activeCompanyView(companies, ["acme"])).toEqual({ kind: "one", company: acme });
  });

  it("counts several active companies", () => {
    expect(activeCompanyView(companies, ["acme", "beta"])).toEqual({ kind: "many", count: 2 });
  });

  it("flags an id that no longer matches a company", () => {
    expect(activeCompanyView(companies, ["gone"])).toEqual({ kind: "unknown" });
  });
});
