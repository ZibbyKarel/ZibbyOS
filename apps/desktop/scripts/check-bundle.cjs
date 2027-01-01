/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads hooks as CommonJS */
// The API and web children are started from `extraResources`, node_modules included.
// electron-builder 26 silently left those node_modules out, which builds an app that
// cannot start, so fail the build if any of them is missing.
const { existsSync } = require("node:fs");
const path = require("node:path");

// One package each child cannot start without.
const REQUIRED = [
  "api/node_modules/@nestjs/core/package.json",
  "web/apps/web/node_modules/next/package.json",
  "web/node_modules/styled-jsx/package.json",
];

exports.default = async function checkBundle(context) {
  const resources =
    context.electronPlatformName === "darwin"
      ? path.join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          "Contents/Resources",
        )
      : path.join(context.appOutDir, "resources");
  const missing = REQUIRED.filter((file) => !existsSync(path.join(resources, file)));
  if (missing.length > 0) {
    throw new Error(`The packaged app is missing ${missing.join(", ")} under ${resources}.`);
  }
};
