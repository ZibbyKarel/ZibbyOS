import { describe, expect, it } from "vitest";
import { extractOperatorTodos } from "./operator-todos";

describe("extractOperatorTodos", () => {
  it("lifts the items of every operator section, wrapped lines joined", () => {
    const md = [
      "# Instagram contests — výsledek 2026-12-03",
      "| # | profil |",
      "## Musíš udělat ty",
      "- **sdílet do story ručně z mobilu: https://x/p/1/**",
      "- č. 8: stáhnout aplikaci",
      "  a přihlásit se k newsletteru",
      "## Poznámky",
      "- screenshot saved",
      "## ✋ Na tobě",
      "* č. 2 (@a): ověřit odpověď",
    ].join("\n");
    expect(extractOperatorTodos(md)).toEqual([
      "sdílet do story ručně z mobilu: https://x/p/1/",
      "č. 8: stáhnout aplikaci a přihlásit se k newsletteru",
      "č. 2 (@a): ověřit odpověď",
    ]);
  });

  it("drops 'nic' answers and task lines; no section → empty", () => {
    expect(extractOperatorTodos("## Na tobě\n- nic\n  wrapped\n")).toEqual([]);
    expect(
      extractOperatorTodos("## Musíš udělat ty\nNic — všechno proběhlo automaticky.\n"),
    ).toEqual([]);
    expect(extractOperatorTodos("## Waiting on you\n- [x] přihlásit: č. 1\n- real\n")).toEqual([
      "real",
    ]);
    expect(extractOperatorTodos("## 1. @a — prize\n- **Musíš udělat ty: x**\n")).toEqual([]);
  });
});
