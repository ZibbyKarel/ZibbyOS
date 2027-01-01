#!/usr/bin/env node
// Every environment variable production code reads must be a row of docs/ops/environment.md,
// filed under one of the groups below; test/demo switches (`TEST_*`) live in
// docs/ops/test-environment.md. Flags --docs / --test-docs point at other copies.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const GROUPS = [
  "Data roots",
  "Network & ports",
  "Secrets & identity",
  "External tools",
  "Sandbox",
  "Logging",
  "Build",
  "Other",
];
// Set by the shell, the OS or a tool; not ours to document.
const AMBIENT = new Set(
  "PATH HOME SHELL PWD USER LANG TMPDIR INIT_CWD NODE_ENV VITEST CI XDG_CONFIG_HOME GIT_SSH_COMMAND TS_NODE_PROJECT BASH_SOURCE".split(
    " ",
  ),
);
const JS_PATTERNS = [
  /\b(?:process\.env|env|e)\.([A-Z][A-Z0-9_]{2,})\b/g,
  /\b(?:process\.env|env)\[["']([A-Z][A-Z0-9_]+)["']\]/g,
  /\bintEnv\(["']([A-Z][A-Z0-9_]+)["']/g,
  /\benvNum\(ctx, ["']([A-Z][A-Z0-9_]+)["']/g,
];
// Only `${NAME:-…}` reads the environment; a bare `${NAME}` is a script's own variable.
const SH_PATTERNS = [/\$\{([A-Z][A-Z0-9_]+):-[^}]*\}/g];

const flag = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const docsFile = flag("--docs", "docs/ops/environment.md");
const testDocsFile = flag("--test-docs", "docs/ops/test-environment.md");

const files = execFileSync(
  "git",
  ["ls-files", "apps/api/src", "apps/api/scripts", "apps/desktop/src", "apps/web", "libs"],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((f) => /\.(ts|tsx|mjs|cjs|js|sh)$/.test(f))
  .filter((f) => !/\.(test|spec)\.|fixture|(^|\/)(test|node_modules|\.next)\//.test(f));

/** name → first file that reads it */
const used = new Map();
for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const pattern of file.endsWith(".sh") ? SH_PATTERNS : JS_PATTERNS)
    for (const [, name] of text.matchAll(pattern))
      if (!AMBIENT.has(name) && !used.has(name)) used.set(name, file);
}

/** name → heading of the table row that documents it (first column, backticked). */
function rows(file) {
  const found = new Map();
  let group = "";
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const heading = /^(##+) (.+?)\s*$/.exec(line);
    if (heading) group = heading[2];
    const cell = /^\|([^|]*)\|/.exec(line)?.[1];
    for (const [, name] of (cell ?? "").matchAll(/`([A-Z][A-Z0-9_]{2,})`/g)) found.set(name, group);
  }
  return found;
}

const docs = rows(docsFile);
const testDocs = rows(testDocsFile);
const problems = [];
for (const [name, file] of used) {
  const target = name.startsWith("TEST_") ? testDocs : docs;
  if (!target.has(name))
    problems.push(
      `${name} (read in ${file}) is not documented in ${target === docs ? docsFile : testDocsFile}`,
    );
}
for (const [name, group] of docs) {
  if (name.startsWith("TEST_")) problems.push(`${name}: TEST_ switches belong in ${testDocsFile}`);
  else if (!GROUPS.includes(group))
    problems.push(`${name}: "${group}" is not a group of ${docsFile}`);
}
for (const name of testDocs.keys())
  if (!name.startsWith("TEST_")) problems.push(`${name}: only TEST_ switches in ${testDocsFile}`);

// A row nothing reads is stale. `NAME` outside the scanned code (a tool we only pass it to,
// a shell script of the repo) counts as read when it appears anywhere in the tracked sources.
const everywhere = execFileSync(
  "git",
  [
    "grep",
    "-hoE",
    "\\b[A-Z][A-Z0-9_]{2,}\\b",
    "--",
    ".",
    ":!docs",
    ":!*.md",
    // The retired names: naming them is not reading them.
    ":!apps/api/src/shared/removed-env*",
  ],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
).split("\n");
const mentioned = new Set(everywhere);
for (const name of [...docs.keys(), ...testDocs.keys()])
  if (!used.has(name) && !mentioned.has(name)) problems.push(`${name}: stale, nothing reads it`);

if (problems.length) {
  console.error(`check:env-docs — ${problems.length} problem(s)\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log("check:env-docs — clean");
