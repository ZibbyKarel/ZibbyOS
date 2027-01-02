import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const webDir = path.resolve(__dirname, "..");
const require = createRequire(path.join(webDir, "package.json"));

describe("globals.css", () => {
  it("has the focus ring's gap when it is compiled from apps/web, as dev and build do", async () => {
    const tailwind = require("@tailwindcss/postcss");
    const postcss = createRequire(require.resolve("@tailwindcss/postcss"))("postcss");
    const from = path.join(webDir, "app/globals.css");
    const { css } = await postcss([tailwind({ base: webDir })]).process(
      await readFile(from, "utf8"),
      { from },
    );
    // Both class strings live in the design system's utils/focus.ts, outside its components.
    expect(css).toContain("focus-visible\\:ring-offset-2");
    expect(css).toContain("focus-visible\\:ring-offset-surface");
  }, 60_000);
});
