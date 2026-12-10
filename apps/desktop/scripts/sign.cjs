/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads hooks as CommonJS */
// electron-builder skips signing when no keychain identity matches, and arm64 macOS
// refuses to run bundles without a signature. Sign the whole bundle after packing
// (the DMG is built afterwards) with one stable self-signed certificate, so the code
// identity - and with it the macOS privacy (TCC) grants - survives updates.
// An ad-hoc signature changes with every build, which re-prompts for every permission.
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const IDENTITY = process.env.ZIBBY_MAC_SIGN_IDENTITY || "ZibbyOS Code Signing";
const KEYCHAIN = process.env.ZIBBY_MAC_SIGN_KEYCHAIN;

exports.default = async function sign(context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  // No -v: a self-signed certificate is not "valid" (untrusted) but still signs fine.
  const found = execFileSync(
    "security",
    ["find-identity", "-p", "codesigning", ...(KEYCHAIN ? [KEYCHAIN] : [])],
    { encoding: "utf8" },
  ).includes(`"${IDENTITY}"`);

  if (!found) {
    if (process.env.CI) {
      throw new Error(
        `Signing identity "${IDENTITY}" not found; refusing to ship an ad-hoc build.`,
      );
    }
    console.warn(
      `\n!!! Identity "${IDENTITY}" not found: signing AD-HOC. Permissions will re-prompt after every update. !!!\n`,
    );
  }
  const keychain = found && KEYCHAIN ? ["--keychain", KEYCHAIN] : [];
  execFileSync(
    "codesign",
    ["--force", "--deep", "--sign", found ? IDENTITY : "-", ...keychain, app],
    {
      stdio: "inherit",
    },
  );
};
