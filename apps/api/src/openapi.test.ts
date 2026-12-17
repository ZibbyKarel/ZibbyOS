import { apiContract } from "./api-contract";
import { generateOpenApi } from "@ts-rest/open-api";
import { describe, expect, it } from "vitest";

describe("api contract", () => {
  // main.ts builds the /docs OpenAPI with `setOperationId`, which uses the leaf route key as
  // the operation id: two routes with the same key anywhere in the tree make boot throw.
  it("has unique operation ids (main.ts generates OpenAPI at boot)", () => {
    expect(() =>
      generateOpenApi(
        apiContract,
        { info: { title: "z.i.b.b.y API", version: "1.0.0" } },
        { setOperationId: true },
      ),
    ).not.toThrow();
  });
});
