import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { readDependencies, versionOf } from "./project-dependencies";

describe("versionOf", () => {
  it("prefers the installed version, else the range minimum, and skips local specs", () => {
    expect(versionOf("^4.17.0", "4.17.21")).toBe("4.17.21");
    expect(versionOf("^4.17.0", undefined)).toBe("4.17.0");
    expect(versionOf(">=1.2.3 <2", undefined)).toBe("1.2.3");
    expect(versionOf("workspace:*", undefined)).toBeNull();
    expect(versionOf("file:../x", undefined)).toBeNull();
    expect(versionOf("github:a/b", undefined)).toBeNull();
    expect(versionOf("latest", undefined)).toBeNull();
  });
});

describe("readDependencies", () => {
  it("reads dependencies + devDependencies with installed versions", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "deps-"));
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({
        dependencies: { lodash: "^4.17.0", "@zibby/contracts": "workspace:*" },
        devDependencies: { "@types/node": "~20.1.0", BAD: "1.0.0" },
      }),
    );
    await fs.mkdir(path.join(dir, "node_modules", "lodash"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "node_modules", "lodash", "package.json"),
      JSON.stringify({ version: "4.17.21" }),
    );
    expect(await readDependencies("shop", dir)).toEqual([
      { projectId: "shop", name: "lodash", version: "4.17.21" },
      { projectId: "shop", name: "@types/node", version: "20.1.0" },
    ]);
    expect(await readDependencies("none", path.join(dir, "missing"))).toEqual([]);
    await fs.rm(dir, { recursive: true, force: true });
  });
});
