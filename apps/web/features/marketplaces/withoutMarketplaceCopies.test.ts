import { describe, expect, it } from "vitest";
import { withoutMarketplaceCopies } from "./withoutMarketplaceCopies";

describe("withoutMarketplaceCopies", () => {
  it("drops local skills shipped by a marketplace plugin, keeps the rest and external ones", () => {
    const local = [{ id: "seo" }, { id: "mine" }, { id: "ext", source: { url: "x" } }];
    const market = [{ id: "zibby:seo" }, { id: "zibby:ext" }];
    expect(withoutMarketplaceCopies(local, market).map((s) => s.id)).toEqual(["mine", "ext"]);
  });
});
