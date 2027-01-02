#!/usr/bin/env node
// PreToolUse approval hook for real `claude -p` agent runs (replaces the old
// stdout-`INTENT` gate that demo scripts faked). Claude Code runs this BEFORE a
// Bash tool call OR a Task (Agent-delegation) call, passing the call as JSON on
// stdin. A hook's stdout never reaches the parent process's pipe, so the gate is
// coordinated through files in the session's own sandbox cwd:
//
//   1. A Bash command the classifier doesn't recognise → allow immediately (exit 0),
//      noted in the `unclassified-bash.ndjson` shadow log. A classifier EXCEPTION asks
//      (`shell.opaque`), and an unreadable stdin event is denied: the gate fails closed.
//   2. A gated command → drop any stale decision, announce it by writing
//      `intent-request.json` (with a fresh `nonce`) into the coordination dir, then BLOCK
//      polling for an `intent-decision.json` that echoes that nonce. We gate:
//        - deletes: the rm family (matched by token basename, so `/bin/rm`, `\rm`,
//          `command rm`, `busybox rm` no longer bypass it), `find … -delete`, `git clean`;
//        - overwrites: bare `>`/`>>` onto a real file (not `/dev/null`), `tee` (no
//          `-a`), `dd of=…`, `truncate`, `sed -i`, `install`, `cp` with ≥2 positional
//          args (best-effort — can't statically know the destination exists);
//        - moves: `mv`;
//        - git publish: `git push` (→ git.push) and force variants (→ git.force_push);
//        - package / image publish (`npm|pnpm|yarn publish`, `cargo publish`, `gem push`,
//          `twine upload`, `docker|podman push`) → deploy (never autonomy-covered, no
//          branch, no ledger exemption; `--dry-run` stays unclassified);
//        - remote destroy: `kubectl … delete`, `aws … delete-*|terminate-*|remove-*`,
//          `aws s3 rb` (and `aws s3 rm` via the rm token) → delete;
//        - `jira issue create` / `jira create` → jira.create_issue;
//        - PRs: `gh pr create` (→ pr.open) and `gh pr merge` (→ pr.merge);
//        - mutating `gh api …` calls (Fáze 17.1): PUT/POST/PATCH/DELETE (or a field
//          flag implying POST) → `pr.merge`/`pr.open` when the path matches, a POST
//          of a PR/issue comment, review comment, reply or COMMENT review →
//          `gh.pr_comment` (Phase 4), else the generic `gh.api_write`;
//        - `glab` (GitLab CLI) → the same actions as `gh` (see `classifyGlab`); unknown glab
//          verbs fail closed to `gh.api_write`;
//        - EVERY `Task` call (an orchestrator delegating to a subagent) → `agent.delegate`
//          (Fáze 2a). Delegation happens entirely inside this one `claude -p` process, so
//          this hook is the only realtime signal the backend gets of a handoff — there is
//          no locked floor rule for it (default allow, Tier 1, just logged), but an
//          operator's own gate-rules.json rule on `action: agent.delegate` (e.g. `ask`)
//          takes effect immediately through the same protocol.
//        - EVERY `mcp__<server>__<tool>` call outside ZibbyOS's own servers and the run's
//          registry servers (see `classifyMcp`): read-only by name → `mcp.read` (floor notify), Never-rule-like
//          names → their existing action, the rest → `mcp.write` (floor ask). Unlike
//          Bash/Task this branch fails CLOSED, and an allowed MCP call exits without a
//          decision so Claude's own permission layer still applies.
//      Only one request is in flight per run (`intent.lock`); parallel calls queue.
//      Independently of all that, a Bash call that hits the approvals decision API
//      (approve/reject/revise/answer) or touches the operator token is hard-denied
//      (`touchesOperatorOnly`) — deciding an approval is the operator's alone.
//   3. RunnerCore watches the dir for the request, routes it through the gate
//      evaluator (allow / ask-a-human / deny), and writes the decision file.
//   4. The hook returns the decision to Claude as `hookSpecificOutput`, which
//      overrides `--permission-mode dontAsk` (verified by spike).
//   5. The hook NEVER outlives Claude Code's hook timeout: a hook killed at that
//      timeout is a NON-decision, and under `dontAsk` the pending command then
//      executes as if approved. So the hook takes its own, shorter deadline as
//      argv[2] and DENIES fail-closed when it elapses, before the CLI kills it.
//
//   6. Ownership (see `analyzeOwnership`): a file the session created itself is its
//      own scratch — overwriting, moving or deleting it later is NOT gated. The
//      per-session ledger `created-files.json` in the coordination dir records each
//      path a Bash/Write call creates; every doubt falls back to the gate.
//
//   7. Free zone (`ZIBBY_FREE_DIRS`, set by RunnerCore): the project checkout, the
//      sandbox, the granted dirs and the temp dirs. A file effect (or a Write/Edit)
//      whose every target lands inside it is not gated at all; one that reaches a
//      path outside it — someone else's system or user folder — always asks, even
//      for a path that doesn't exist yet. Without the env (tests, non-RunnerCore
//      callers) the old behaviour stands: only pre-existing, non-owned files gate.
//
// The coordination directory is the run's sandbox, passed explicitly by RunnerCore as
// `ZIBBY_INTENT_DIR`. We must NOT use the Bash call's own cwd: an agent runs `rm`/`git`
// *inside* the granted target (or its worktree spawn cwd), so trusting `input.cwd`
// would drop the request where the core never watches, stranding the gate.
//
// Denylist honesty: this is a best-effort matcher, not a sandbox. Every classifier sees
// the segment through `commandForms`: leading `X=1` assignments, a path-qualified binary
// (`/usr/bin/git`, `./node_modules/.bin/gh`) and a wrapper prefix (`env`, `sudo`,
// `command`, `exec`, `nohup`, `time`, `nice`, `timeout`, `xargs`, …) classify like the
// bare command; `bash|sh|zsh -c '…'` and `eval '…'` strings are lexed and classified
// recursively (an unlexable one asks). It still does NOT catch: a command assembled at
// runtime (`eval "$CMD"`, `$(…)` it can't normalize, `echo … | sh`, `bash script.sh`), an
// aliased binary or a runner it doesn't know (`npx`, `env -S`), interpreter code
// (`python -c`, `node -e`), or a raw `curl -X POST|DELETE` to any API that bypasses its
// CLI entirely. `gh api …` mutations ARE caught (Fáze 17.1): an explicit `-X`/`--method`
// of PUT/POST/PATCH/DELETE, or a field flag that implies an implicit POST body — routed
// to `pr.merge` (REST `/merges`, `pulls/<n>/merge`, a GraphQL merge mutation) /
// `pr.open` when the request semantically matches, else the generic `gh.api_write`. A
// plain `gh api` GET (optionally `--paginate`) stays unclassified — reads are Tier-1.
// The locked floor + the non-interactive run shape are the real guarantees; this just
// routes the common idioms to the gate.

import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REQUEST_FILE = "intent-request.json";
const DECISION_FILE = "intent-decision.json";
const LEDGER_FILE = "created-files.json";
const LOCK_FILE = "intent.lock";
/** Shadow log of Bash calls that ended unclassified (allowed): data for "should unknown ask?". */
const SHADOW_LOG_FILE = "unclassified-bash.ndjson";
const POLL_MS = 200;

/**
 * Fallback approval deadline when no argv deadline was passed (a non-RunnerCore
 * invocation). Claude Code kills a hook at its configured timeout — 600 s by
 * default — and treats the kill as a non-decision that lets the command run, so
 * the fallback must deny safely below that default.
 */
const DEFAULT_DEADLINE_S = 540;

// File-removal binaries invoked directly. Matched by comparing each shell token's
// `path.basename()` against this set (see `isDestructive`/`parseTargets`) rather
// than a boundary-character regex — a regex's leading character class can never
// anticipate every prefix, and in fact didn't: `/bin/rm foo`, `\rm foo`,
// `command rm foo`, `busybox rm foo` all evaded the old `RM_FAMILY` regex because
// none of `/`, `\`, or a wrapper token were in its boundary class. Token/basename
// matching fixes all four shapes in one change, since `rm` still shows up as its
// own token (or basename of a path-qualified one) in every case.
const RM_FAMILY_NAMES = new Set(["rm", "rmdir", "unlink", "shred", "trash", "trash-put"]);

/**
 * Chain-severity rank: when a command chains several gated segments, we announce
 * the single most severe one. pr.merge (a locked deny) outranks a force-push, which
 * outranks a generic `gh api` write (unknown effect — could be anything from adding
 * a comment to deleting a ref, so it's ranked above the two *known*, bounded
 * git-publish actions below it), which outranks opening a PR, which outranks a
 * plain push, which outranks a delete.
 */
export const ACTION_RANK = {
  delete: 0,
  overwrite: 0,
  move: 0,
  "git.push": 1,
  "jira.create_issue": 1,
  "pr.open": 2,
  "gh.pr_comment": 3,
  "gh.api_write": 4,
  "git.force_push": 5,
  deploy: 6,
  "pr.merge": 7,
};

/** Czech presentation per push/PR action (delete carries its own, target-aware copy). */
const ACTION_META = {
  "git.push": {
    summary: "Push větve na remote",
    consequence: "Commity se objeví na vzdáleném repozitáři.",
  },
  "git.force_push": {
    summary: "Force-push větve (přepíše vzdálenou historii)",
    consequence: "Vzdálená historie větve bude přepsána — nevratné pro ostatní.",
  },
  "pr.open": {
    summary: "Otevřít pull request",
    consequence: "Vznikne PR viditelný v repozitáři; spustí CI i notifikace.",
  },
  "pr.merge": {
    summary: "Sloučit pull request do cílové větve",
    consequence: "Sloučení je nevratná publikace — systémový floor ho zakazuje (deny).",
  },
  "gh.pr_comment": {
    summary: "Komentář nebo review na PR (gh api)",
    consequence: "Na GitHubu se objeví komentář nebo review pod tvým účtem.",
  },
  publish: {
    summary: "Publikovat balíček nebo image do registru",
    consequence:
      "Verze se objeví ve veřejném nebo sdíleném registru — zpravidla ji nejde vzít zpět.",
  },
  "jira.create_issue": {
    riskType: "odeslani",
    summary: "Založit Jira issue (CLI)",
    consequence: "V Jiře vznikne nové issue pod tvým účtem.",
  },
  "gh.api_write": {
    summary: "Mutační volání GitHub API (gh api)",
    consequence:
      "Neznámý dopad — může měnit nastavení, oprávnění nebo obsah repozitáře na GitHubu.",
  },
  "shell.opaque": {
    riskType: "mazani",
    summary: "Příkaz se nepodařilo zařadit",
    consequence: "Gate nevidí, co příkaz skutečně spustí — zkontroluj celý text.",
  },
};

/**
 * True for shell commands that delete files — one of the families we gate. A
 * denylist is inherently leaky, but it must at least cover the idioms an autonomous
 * tidy/clean agent reaches for: the rm family (by token basename — see
 * `RM_FAMILY_NAMES`), `find … -delete` (the `.DS_Store` sweep, no rm token), and
 * `git clean` (removes untracked files). `tokens` is the already-tokenized segment
 * (see `classifySegment`); `segment` is the raw string, still needed for the
 * `find`/`git clean` regexes below.
 */
function isDestructive(segment, tokens) {
  if (tokens.some((t) => RM_FAMILY_NAMES.has(path.basename(t)))) return true;
  if (/\bfind\b[\s\S]*\s-delete(\s|$)/.test(segment)) return true;
  if (/\bgit\s+clean(\s|$)/.test(segment)) return true;
  return false;
}

/**
 * Quote- and escape-aware tokenizer so a spaced target stays one token whether it
 * was quoted (`"zibby-ascii 2.txt"`) or backslash-escaped (`zibby-ascii\ 2.txt`).
 */
function tokenize(command) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|((?:\\.|[^\s\\])+)/g;
  let m;
  while ((m = re.exec(command)) !== null) {
    const unquoted = m[3] === undefined ? undefined : m[3].replace(/\\(.)/g, "$1");
    tokens.push(m[1] ?? m[2] ?? unquoted);
  }
  return tokens;
}

/**
 * Best-effort: pull the file targets out of an `rm`-style command for the card.
 * Splits on shell operators and collects the positional args of each rm-family
 * segment. `find`/`git clean` carry no enumerable targets (implicit set), so the
 * command-string preview stays the source of truth there.
 */
function parseTargets(command) {
  const targets = [];
  for (const segment of command.split(/&&|\|\||;|\|/)) {
    const tokens = tokenize(segment.trim());
    if (!RM_FAMILY_NAMES.has(path.basename(tokens[0] ?? ""))) continue;
    for (const tok of tokens.slice(1)) {
      if (tok && !tok.startsWith("-")) targets.push(tok);
    }
  }
  return targets;
}

/** Normalize subshell/command-substitution boundaries to whitespace so a leading
 * `$(git push` / `` `gh pr merge `` tokenizes to `git`/`gh` as the first token. */
function normalizeSegment(segment) {
  return segment.replace(/\$\(|[`()]/g, " ").trim();
}

/** `push.pushOption` (git config keys are case-insensitive). */
const PUSH_OPTION_KEY = /^push\.pushoption$/i;
/** A GitLab push option that merges the MR on its own (`=false` switches it off). */
const AUTO_MERGE_PUSH_OPTION =
  /^merge_request\.(?:merge_when_pipeline_succeeds|auto_merge)(?:=(?!false$).*)?$/i;
/** `git config` forms that only read. */
const GIT_CONFIG_READS = new Set([
  "get",
  "list",
  "--get",
  "--get-all",
  "--get-regexp",
  "--get-urlmatch",
  "--list",
  "-l",
]);

/**
 * Classify a `git …` segment as a push (with branch) / force-push, or null. A push option
 * (`-o`, `--push-option`, `-c push.pushOption=…`) reaches the remote as an instruction: a
 * GitLab auto-merge option is a merge (`pr.merge`), any other one keeps the push but drops
 * `branch`/`branches`, so a branch-scoped allow rule can never cover it. `git config` that
 * sets `push.pushOption` (every later push carries it) is `gh.api_write`.
 */
function classifyGit(tokens) {
  if (tokens[0] !== "git") return null;
  const pushOptions = [];
  let hiddenPushOption = false; // `--config-env=push.pushOption=<ENV>`: value unknown
  let i = 1;
  // Skip git's global options (some take a separate value).
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === "-C" || t === "-c" || /^--(git-dir|work-tree|namespace)$/.test(t)) {
      const value = tokens[i + 1] ?? "";
      if (t === "-c") {
        const eq = value.indexOf("=");
        const key = eq === -1 ? value : value.slice(0, eq);
        if (PUSH_OPTION_KEY.test(key)) pushOptions.push(eq === -1 ? "" : value.slice(eq + 1));
      }
      i += 2;
      continue;
    }
    if (/^--config-env=push\.pushoption=/i.test(t)) hiddenPushOption = true;
    // Every other global option is a lone flag (`--no-pager`, `-p`, `--bare`, `--x=y`).
    if (t.startsWith("-")) {
      i += 1;
      continue;
    }
    break;
  }
  if (tokens[i] === "config") return classifyGitConfig(tokens.slice(i + 1));
  if (tokens[i] !== "push") return null;
  const rest = [];
  for (let j = i + 1; j < tokens.length; j++) {
    const t = tokens[j];
    // git accepts abbreviated long options (`--push-o`, `--push-opt=…`) and bundled short
    // flags (`-uo X`, `-fo X`, `-uoX`), so match those too.
    const long = /^--push-o[a-z]*(?:=(.*))?$/.exec(t);
    const short = /^-([a-zA-Z0-9]*?)o(.*)$/.exec(t);
    if (long) {
      pushOptions.push(long[1] ?? tokens[++j] ?? "");
    } else if (short && !t.startsWith("--")) {
      pushOptions.push(short[2] || (tokens[++j] ?? ""));
      if (short[1]) rest.push(`-${short[1]}`);
    } else rest.push(t);
  }
  const isForce = rest.some((t) => t === "-f" || t.startsWith("--force") || t.startsWith("+"));
  if (hiddenPushOption || pushOptions.some((o) => AUTO_MERGE_PUSH_OPTION.test(o))) {
    return { action: "pr.merge" };
  }
  if (pushOptions.length) return { action: isForce ? "git.force_push" : "git.push" };
  // Positional args after `push` are `[remote?, refspec…]` (`--repo=` names the remote,
  // so then every positional is a refspec). `branches` is every destination ref (the part
  // after `:`, `+` and `refs/heads/` stripped) so a branch rule (a `pushBranches` entry) sees all
  // of them. `branch` — the one autonomy may cover — is set only for exactly one plain
  // refspec and no flag that changes what gets pushed (`--all`/`--mirror`/`--tags`/
  // `--delete`, a `:dst` delete); anything else leaves it unset (fails closed).
  const positionals = rest.filter((t) => !t.startsWith("-"));
  const refspecs = rest.some((t) => t.startsWith("--repo")) ? positionals : positionals.slice(1);
  const branches = refspecs
    .map((r) => (r.includes(":") ? r.split(":").pop() : r.replace(/^\+/, "")))
    .map((r) => r.replace(/^refs\/heads\//, ""))
    .filter(Boolean);
  const plainFlags = new Set(["-u", "--set-upstream", "-q", "--quiet", "-v", "--verbose"]);
  const single =
    refspecs.length === 1 &&
    !refspecs[0].startsWith(":") &&
    rest.every((t) => !t.startsWith("-") || plainFlags.has(t));
  const branch = single ? branches[0] : undefined;
  return {
    action: isForce ? "git.force_push" : "git.push",
    branch,
    ...(branch === undefined && branches.length ? { branches } : {}),
  };
}

/** `git config …` (args after `config`): writing `push.pushOption` → `gh.api_write`, else null. */
function classifyGitConfig(args) {
  if (!args.some((t) => PUSH_OPTION_KEY.test(t))) return null;
  if (args.some((t) => GIT_CONFIG_READS.has(t))) return null;
  return { action: "gh.api_write" };
}

/**
 * Flags accepted by `gh api` that consume the following token as their value —
 * so that value never gets mistaken for the request path. `-f`/`-F`/`--field`/
 * `--raw-field`/`--input` additionally imply an implicit POST body (tracked
 * separately, see {@link classifyGhApi}).
 */
const GH_API_FIELD_FLAGS = new Set(["-f", "-F", "--field", "--raw-field", "--input"]);
const GH_API_VALUE_FLAGS = new Set([
  "-X",
  "--method",
  "-R",
  "--repo",
  "-H",
  "--header",
  "-q",
  "--jq",
  "-t",
  "--template",
  "--hostname",
  "--cache",
]);

/**
 * Classify a `gh api <path> …` segment (Fáze 17.1 — the gap the header comment
 * used to admit by name). A mutating call is one with an explicit `-X`/`--method`
 * of PUT/POST/PATCH/DELETE, or any field flag (`-f`/`-F`/`--field`/`--raw-field`/
 * `--input`) — gh sends those as an implicit POST body even with no `-X`. A plain
 * GET (optionally `--paginate`) is left unclassified: reads are Tier-1.
 *
 * Two request shapes get an existing, semantically matching intent: a path
 * containing `/merges` IS a REST merge (`pr.merge`); a POST whose path ends in
 * `/pulls` IS creating a pull request (`pr.open`). Every other mutating call falls
 * back to the generic `gh.api_write` intent — `action` is a free string across the
 * approval/gate contracts (`z.string()`, no closed enum), so adding this new kind
 * costs nothing structurally; it just needs its own floor rule (see
 * `policy.storage.service.ts`) so it doesn't silently default-allow.
 */
function classifyGhApi(tokens, startIdx) {
  let method;
  let hasFieldFlag = false;
  let pathArg;
  for (let j = startIdx; j < tokens.length; j++) {
    const t = tokens[j];
    if (t === undefined) continue;
    // `-X=PUT`, `--method=PUT` and the glued `-XPUT`.
    const eqMatch = /^(?:-X=?|--method=)(.+)$/.exec(t);
    if (eqMatch) {
      method = eqMatch[1];
      continue;
    }
    if (/^(-X|--method)$/i.test(t)) {
      method = tokens[j + 1];
      j += 1;
      continue;
    }
    if (GH_API_FIELD_FLAGS.has(t)) {
      hasFieldFlag = true;
      j += 1;
      continue;
    }
    if (/^--(field|raw-field|input)=/.test(t) || /^-[fF]./.test(t)) {
      hasFieldFlag = true; // `--flag=value` and glued `-fkey=value`: same implicit POST body
      continue;
    }
    if (GH_API_VALUE_FLAGS.has(t)) {
      j += 1;
      continue;
    }
    if (t.startsWith("-")) continue; // unknown flag — best-effort, assume no value
    if (pathArg === undefined) pathArg = t;
  }
  // Field flags send an implicit POST when no explicit method was given.
  const effectiveMethod = method ?? (hasFieldFlag ? "POST" : undefined);
  if (effectiveMethod === undefined || !/^(PUT|POST|PATCH|DELETE)$/i.test(effectiveMethod)) {
    return null;
  }
  const path = (pathArg ?? "").replace(/\?.*$/, "").replace(/\/$/, "").replace(/^\//, "");
  if (path === "graphql" && GRAPHQL_MERGE.test(tokens.join(" "))) return { action: "pr.merge" };
  if (path === "graphql" && isGraphqlRead(tokens)) return null;
  if (path.includes("/merges") || GH_PR_MERGE_PATH.test(path)) return { action: "pr.merge" };
  if (/^POST$/i.test(effectiveMethod) && path.endsWith("/pulls")) return { action: "pr.open" };
  if (isPrCommentPost(effectiveMethod, path, tokens)) return { action: "gh.pr_comment" };
  return { action: "gh.api_write" };
}

/**
 * `gh api graphql` is always a POST, but a `query { … }` document only reads. It is a read
 * when an inline `query=` field opens with `query` / `{` and nothing in the call says
 * `mutation`; a file (`@…`), `--input` or a substituted body can't be inspected and stays a
 * write.
 */
function isGraphqlRead(tokens) {
  if (tokens.some((t) => t === "--input" || (t ?? "").startsWith("--input="))) return false;
  const text = tokens.join(" ");
  if (/\$\(|`/.test(text) || (text.match(/(?:^|\s|=)query=/g) ?? []).length !== 1) return false;
  return /(?:^|\s|=)query=['"]?\s*(?:query\b|\{)/.test(text) && !/\bmutation\b/i.test(text);
}

/** `PUT repos/<o>/<r>/pulls/<n>/merge` — the REST merge of a PR. */
const GH_PR_MERGE_PATH = /^repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/merge$/;
/** GraphQL mutations that merge (now or once checks pass). */
const GRAPHQL_MERGE = /\b(mergePullRequest|enablePullRequestAutoMerge|mergeBranch)\b/;

/** Phase 4 — the REST paths that post a PR/issue comment, a review comment or a thread reply. */
const PR_COMMENT_PATH =
  /^\/?repos\/[^/]+\/[^/]+\/(?:pulls\/\d+\/comments(?:\/\d+\/replies)?|issues\/\d+\/comments)$/;

/**
 * A POST that only adds a comment gets its own `gh.pr_comment` intent (the narrow class
 * autonomy may let through). Reviews (`/pulls/<n>/reviews`) are not here at all: a
 * review carries a verdict, and ZIBBY posts its reviews server-side through the
 * pr-review flow. An `--input` body can't be inspected, so it stays `gh.api_write`.
 */
function isPrCommentPost(method, path, tokens) {
  if (!/^POST$/i.test(method) || !PR_COMMENT_PATH.test(path)) return false;
  return !tokens.some((t) => t === "--input" || (t ?? "").startsWith("--input="));
}

/** Classify a `gh …` segment as opening/merging a PR, or a mutating `gh api` call. */
function classifyGh(tokens) {
  if (tokens[0] !== "gh") return null;
  // The group and verb are the first two words; `-R x`/`--repo x` and other flags may sit
  // before or between them (`gh pr -R o/r merge 1`, `gh --repo=o/r pr merge 1`).
  const words = [];
  const wordIdx = [];
  for (let k = 1; k < tokens.length && words.length < 2; k++) {
    const t = tokens[k];
    if (t === "-R" || t === "--repo") k += 1;
    else if (!t.startsWith("-")) {
      words.push(t);
      wordIdx.push(k);
    }
  }
  const [sub, verb] = words;
  const i = wordIdx[0] ?? tokens.length;
  if (sub === "pr") {
    const prSub = verb;
    if (prSub === "create") return { action: "pr.open" };
    if (prSub === "merge") return { action: "pr.merge" };
    // A review carries a verdict (approve / request changes): a write, not a comment.
    if (prSub === "review") return { action: "gh.api_write" };
    if (prSub === "comment") return { action: "gh.pr_comment" };
    return null;
  }
  if (sub === "issue" && verb === "comment") return { action: "gh.pr_comment" };
  if (sub === "api") return classifyGhApi(tokens, i + 1);
  if (sub === "stack") return classifyGhStack(verb);
  return null;
}

/**
 * `gh stack …` (github/gh-stack): push/submit/sync push every branch of the stack with
 * force-with-lease → `git.force_push`; merge merges PRs → `pr.merge`; link/unstack rewrite
 * the remote stack → `gh.api_write`. Local verbs (rebase, checkout, view, add, …) stay Tier-1.
 */
function classifyGhStack(verb) {
  if (verb === "push" || verb === "submit" || verb === "sync") return { action: "git.force_push" };
  if (verb === "merge") return { action: "pr.merge" };
  if (verb === "link" || verb === "unstack") return { action: "gh.api_write" };
  return null;
}

// ── GitLab CLI (`glab`) — mapped onto the same actions as `gh` ───────────────
//
// Fails CLOSED: a glab subcommand that is not on the read-only lists below is a
// write (`gh.api_write`), so an unknown or future command never passes ungated.
// glab accepts value-taking flags before the group/verb (`glab -m x mr merge 1`), so
// whenever a flag precedes the word taken as group or verb the parse is "ambiguous"
// and fails UPWARD: every later word is checked and the highest-ranked match wins.

/** glab flags that consume the next token (adds to the `gh api` set). */
const GLAB_API_VALUE_FLAGS = new Set([...GH_API_VALUE_FLAGS, "--placeholder", "--output"]);
const GLAB_API_FIELD_FLAGS = new Set([...GH_API_FIELD_FLAGS, "--form"]);

/** Notes and discussions on an MR/issue → the comment class (approvals carry a verdict: api_write). */
const GLAB_COMMENT_PATH =
  /(?:^|\/)(?:merge_requests|issues)\/[^/]+\/(?:notes(?:\/[^/]+)?|discussions(?:\/[^/]+(?:\/notes(?:\/[^/]+)?)?)?)$/;
const GLAB_MERGE_PATH = /(?:^|\/)merge_requests\/[^/]+\/merge$/;

/**
 * Classify a `glab api <path> …` call. `tokens` is the whole segment and `apiIdx` the
 * index of the `api` token: method/field flags count wherever they sit (also before
 * `api`), the path is the first non-flag token after it.
 */
function classifyGlabApi(tokens, apiIdx) {
  let method;
  let hasFieldFlag = false;
  let pathArg;
  for (let j = 1; j < tokens.length; j++) {
    const t = tokens[j];
    if (t === undefined || j === apiIdx) continue;
    const eq = /^(?:-X|--method=)(.+)$/.exec(t);
    if (eq) {
      method = eq[1].replace(/^=/, "");
      continue;
    }
    if (t === "-X" || t === "--method") {
      method = tokens[j + 1];
      j += 1;
      continue;
    }
    if (GLAB_API_FIELD_FLAGS.has(t)) {
      hasFieldFlag = true;
      j += 1;
      continue;
    }
    if (/^--(field|raw-field|input|form)=/.test(t) || /^-[fF]./.test(t)) {
      hasFieldFlag = true; // `--flag=value` and glued `-fkey=value`
      continue;
    }
    if (GLAB_API_VALUE_FLAGS.has(t)) {
      j += 1;
      continue;
    }
    if (t.startsWith("-")) continue;
    if (j > apiIdx && pathArg === undefined) pathArg = t;
  }
  const path = (pathArg ?? "").replace(/\?.*$/, "").replace(/\/$/, "");
  const effectiveMethod = method ?? (hasFieldFlag ? "POST" : "GET");
  const readMethod = /^(GET|HEAD|OPTIONS)$/i.test(effectiveMethod);
  // graphql is always a POST; a query/mutation lives in a field (or a body we can't
  // read, e.g. multi-line or `$(cat …)`), so any field flag is a write, like gh.
  if (path === "graphql") return hasFieldFlag || !readMethod ? { action: "gh.api_write" } : null;
  if (readMethod) return null;
  if (GLAB_MERGE_PATH.test(path)) return { action: "pr.merge" };
  if (GLAB_COMMENT_PATH.test(path)) return { action: "gh.pr_comment" };
  return { action: "gh.api_write" };
}

/** Verbs that only read, per `glab` command group (aliases included). Anything else writes. */
const GLAB_READ_VERBS = {
  mr: ["view", "show", "list", "ls", "diff", "checkout", "approvers", "issues"],
  issue: ["view", "show", "list", "ls"],
  // `ci view` is interactive (can retry/cancel jobs) but needs a TTY, which Bash has none.
  ci: ["status", "view", "trace", "list", "ls", "get", "lint", "config", "artifact"],
  release: ["list", "view", "download"],
  repo: ["view", "clone", "list", "search", "contributors"],
  variable: ["get", "list", "export"],
  auth: ["status"],
  config: ["get", "path"],
  alias: ["list"],
  // `glab stack sync` force-pushes (see glabVerbAction); the rest of the group edits local stack state.
  stack: ["list", "first", "last", "next", "prev", "move"],
};
const GLAB_GROUP = {
  "merge-request": "mr",
  incident: "issue",
  issues: "issue",
  pipe: "ci",
  pipeline: "ci",
};
/** Top-level commands with no verb that never touch GitLab state. */
const GLAB_NO_VERB_READS = new Set(["version", "check-update", "whatsnew", "completion", "help"]);

/** The action a group + verb maps to (or null: read / unknown — the caller decides). */
function glabVerbAction(group, verb, tokens) {
  if (group === "mr") {
    if (/^(create|new|for|update)$/.test(verb)) {
      // `--auto-merge` makes the MR merge itself once checks pass: a merge.
      const auto = tokens.some((t) => t === "--auto-merge" || /^--auto-merge=(?!false$)/i.test(t));
      if (auto) return { action: "pr.merge" };
      if (verb !== "update") return { action: "pr.open" };
    }
    if (verb === "merge" || verb === "accept") return { action: "pr.merge" };
    if (/^(note|comment)$/.test(verb)) return { action: "gh.pr_comment" };
    // approve/revoke/unapprove carry a verdict, like a GitHub review → gh.api_write
  }
  if (group === "stack" && verb === "sync") return { action: "git.force_push" };
  if (group === "issue" && /^(note|comment)$/.test(verb)) return { action: "gh.pr_comment" };
  // A read that prints the stored token hands out a credential: gate it like a write.
  if (group === "auth" && tokens.some((t) => t === "-t" || t === "--show-token")) {
    return { action: "gh.api_write" };
  }
  if (group === "config" && verb === "get" && tokens.some((t) => /token/i.test(t))) {
    return { action: "gh.api_write" };
  }
  return GLAB_READ_VERBS[group]?.includes(verb) ? null : { action: "gh.api_write" };
}

/**
 * Classify a `glab …` segment like `classifyGh`: `api` goes through {@link classifyGlabApi},
 * MR/issue verbs map onto `pr.open`/`pr.merge`/`gh.pr_comment`, and every command group's
 * non-read verb (or any unknown command) is `gh.api_write`. Help (`-h`/`--help` before any
 * other flag, so no flag can swallow it as its value) and {@link GLAB_NO_VERB_READS} stay
 * ungated. `-R/--repo <v>`, `--repo=v`, `-Rv`, `--hostname <v>` and `--hostname=v` are known
 * and skipped. Reads that print a credential (`auth status -t/--show-token`, `config get`
 * of any key containing `token`) are `gh.api_write`.
 */
function classifyGlab(tokens) {
  if (tokens[0] !== "glab") return null;
  const words = []; // non-flag tokens after `glab`
  const wordIdx = []; // their index in `tokens`
  let flagAt; // number of words seen when the first unknown flag appeared
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === undefined) continue;
    if (t === "-R" || t === "--repo" || t === "--hostname") i += 1;
    else if (/^(--repo=|--hostname=|-R.)/.test(t)) continue;
    else if (t.startsWith("-")) {
      if ((t === "-h" || t === "--help") && flagAt === undefined) return null;
      flagAt ??= words.length;
    } else {
      words.push(t);
      wordIdx.push(i);
    }
  }
  if (words.length === 0) return null;
  const top = words[0];
  // A flag before the group, or between group and verb (when the group has verbs), may
  // have swallowed the real group/verb as its value → fail upward over every word.
  const ambiguous =
    flagAt !== undefined &&
    (flagAt === 0 || (flagAt === 1 && top !== "api" && !GLAB_NO_VERB_READS.has(top)));
  if (!ambiguous) {
    if (GLAB_NO_VERB_READS.has(top)) return null;
    if (top === "api") return classifyGlabApi(tokens, wordIdx[0]);
    const group = GLAB_GROUP[top] ?? top;
    const verb = words[1];
    if (verb === undefined) return GLAB_READ_VERBS[group] ? null : { action: "gh.api_write" };
    return glabVerbAction(group, verb, tokens);
  }
  let best = { action: "gh.api_write" };
  const consider = (c) => {
    if (c && ACTION_RANK[c.action] > ACTION_RANK[best.action]) best = c;
  };
  for (const w of words) {
    consider(glabVerbAction("mr", w, tokens));
    consider(glabVerbAction("issue", w, tokens));
  }
  // Every `api` word may be the real one (a flag can take the first as its value).
  const apiPositions = words.flatMap((w, k) => (w === "api" ? [k] : []));
  let readApi = false;
  for (const apiPos of apiPositions) {
    const api = classifyGlabApi(tokens, wordIdx[apiPos]);
    consider(api);
    // A clean `api <path>` GET (api + one word) with no stronger match is a read.
    if (api === null && words.length - apiPos <= 2) readApi = true;
  }
  if (readApi && best.action === "gh.api_write") return null;
  return best;
}

/**
 * Package / image publish CLIs → `deploy` (operator decision, A28a): shipping an artifact
 * to a registry is a release. Autonomy never covers `deploy`, it carries no branch, and
 * it is not a file action the ownership ledger could lift.
 * Subcommand = the first non-flag word (`pnpm -r publish` yes, `pnpm --filter x publish`
 * no — best-effort); any `--dry-run` leaves it unclassified.
 */
function isPublish(tokens) {
  const cmd = path.basename(tokens[0] ?? "");
  const args = tokens.slice(1);
  if (args.includes("--dry-run")) return false;
  const [a, b] = args.filter((t) => !t.startsWith("-"));
  if (cmd === "npm" || cmd === "pnpm") return a === "publish";
  if (cmd === "yarn") return a === "publish" || (a === "npm" && b === "publish");
  if (cmd === "cargo") return a === "publish";
  if (cmd === "gem") return a === "push";
  if (cmd === "twine") return a === "upload";
  if (cmd === "docker" || cmd === "podman") return a === "push" || (a === "image" && b === "push");
  return false;
}

/**
 * Cloud / cluster resource destruction → `delete`. `aws s3 rm` is already caught by the
 * rm-family token; `kubectl` matches a `delete` word anywhere (`kubectl -n x delete …`).
 */
function isRemoteDestroy(tokens) {
  const cmd = path.basename(tokens[0] ?? "");
  const args = tokens.slice(1);
  if (cmd === "kubectl") return args.includes("delete");
  if (cmd === "aws") {
    return (
      args.some((t) => /^(delete|terminate|remove)-/.test(t)) ||
      (args.includes("s3") && args.includes("rb"))
    );
  }
  return false;
}

/** `jira issue create` (jira-cli) / `jira create` (go-jira) → `jira.create_issue`. */
function isJiraCreate(tokens) {
  if (path.basename(tokens[0] ?? "") !== "jira") return false;
  const [a, b] = tokens.slice(1).filter((t) => !t.startsWith("-"));
  return a === "create" || (/^issues?$/.test(a ?? "") && b === "create");
}

/**
 * File-overwrite/rename commands whose destination isn't statically knowable to be
 * new vs. pre-existing — gated as best-effort (the file's own documented posture),
 * accepting some false positives over missing a real overwrite. Command identity is
 * by token basename (`path.basename(tokens[0])`), so a path-qualified invocation
 * (`/usr/bin/mv a b`) is recognised the same way the rm-family fix recognises
 * `/bin/rm`. Returns the enrichment kind (`"move"` / `"overwrite"`) or `null`.
 */
function classifyFsCommand(tokens) {
  const cmd = path.basename(tokens[0] ?? "");
  if (cmd === "mv") return "move";
  if (cmd === "cp") {
    // Can't know statically whether the destination already exists; gate any cp
    // that takes ≥2 positional (non-flag) args, per the file's best-effort posture.
    const positionals = tokens.slice(1).filter((t) => !t.startsWith("-"));
    return positionals.length >= 2 ? "overwrite" : null;
  }
  if (cmd === "tee") {
    // `-a`/`--append` doesn't truncate the destination; a bare `tee` does.
    const appends = tokens.slice(1).some((t) => t === "-a" || t === "--append");
    return appends ? null : "overwrite";
  }
  if (cmd === "dd") return tokens.slice(1).some((t) => /^of=/.test(t)) ? "overwrite" : null;
  if (cmd === "truncate") return "overwrite";
  if (cmd === "install") return "overwrite";
  if (cmd === "sed") return tokens.slice(1).some((t) => /^-i/.test(t)) ? "overwrite" : null;
  return null;
}

/**
 * True for a bare `>`/`>>` shell redirect onto a real file target — the idiom
 * `tokenize()` can't reliably isolate (the operator can be glued to its target with
 * no whitespace, e.g. `>file`). Scans the raw segment for a redirect operator,
 * skipping fd-duplication forms (`2>&1`, `>&2`, `>&-`) and a `/dev/null` discard
 * target (not a real-file overwrite) — both explicitly required to stay ungated.
 */
const DEV_SINKS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"]);

function classifyRedirectOverwrite(segment) {
  // Quote-aware first: a `>` inside a quoted string (`grep "a->b"`) is no redirect,
  // and `2>/dev/null)` inside `$(…)` targets `/dev/null`, not `/dev/null)`. Only an
  // unlexable segment (a quote the naive chain split cut in half) takes the raw scan.
  const lexed = lex(segment);
  if (lexed) {
    return lexed.some((s) => s.redirects.some((t) => t === null || !DEV_SINKS.has(t)));
  }
  const re = /\d*(>{1,2})(&[-\d]+)?\s*(\S+)?/g;
  let m;
  while ((m = re.exec(segment)) !== null) {
    if (m[2]) continue; // fd duplication, e.g. `2>&1` — not a file write
    const target = m[3] ? m[3].replace(/^["']|["']$/g, "") : "";
    if (!target || target === "/dev/null") continue;
    return true;
  }
  return false;
}

/** One-line, bounded form of a command — the key fact when nothing narrower (a branch, a file) names the target. */
function commandFact(command) {
  const line = String(command ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** "a.txt" / "a.txt a 2 dalších": the first target and how many more there are. */
function targetsFact(targets) {
  const [first, ...more] = targets;
  return more.length ? `${first} a ${more.length} dalších` : first;
}

/** Build the full classification (action + display enrichment) for one action. */
function enrich(action, { branch, branches, command, meta: metaKey, remote } = {}) {
  if (action === "delete" && remote) {
    return {
      action,
      riskType: "mazani",
      summary: `Smazat nebo ukončit vzdálené prostředky: ${commandFact(command)}`,
      consequence: "Prostředky v clusteru nebo cloudu budou nevratně odstraněny.",
      preview: { kind: "command", shell: "bash", cmd: command, targets: [] },
    };
  }
  if (action === "delete") {
    const targets = parseTargets(command);
    return {
      action: "delete",
      riskType: "mazani",
      summary: targets.length
        ? `Smazat ${targetsFact(targets)}`
        : `Smazat soubory odpovídající příkazu: ${commandFact(command)}`,
      consequence: "Vypsané soubory budou nevratně odstraněny.",
      preview: {
        kind: "command",
        shell: "bash",
        cmd: command,
        note: targets.length ? `${targets.length} cílů` : undefined,
        targets,
      },
    };
  }
  if (action === "overwrite" || action === "move") {
    // Irreversible-external-effect in the same way delete is (§Design), so it
    // reuses the "mazani" risk type the dashboard already renders correctly —
    // but keeps its own action id (not "delete") so gate rules and the approval
    // card can distinguish an overwrite/move from an actual deletion.
    return {
      action,
      riskType: "mazani",
      summary: `${action === "move" ? "Přesunout nebo přejmenovat soubor" : "Přepsat soubor"}: ${commandFact(command)}`,
      consequence:
        action === "move"
          ? "Soubor bude přesunut nebo přejmenován — může skončit mimo sledovaný adresář."
          : "Cílový soubor bude přepsán nebo zkrácen — původní obsah může být nenávratně ztracen.",
      preview: { kind: "command", shell: "bash", cmd: command, targets: [] },
    };
  }
  const meta = ACTION_META[metaKey ?? action];
  return {
    action,
    ...(branch ? { branch } : {}),
    riskType: meta.riskType ?? "push",
    // The key fact: the branch, else every destination branch, else the command itself.
    summary: `${meta.summary} (${branch ?? (branches?.length ? branches.join(", ") : commandFact(command))})`,
    consequence: meta.consequence,
    preview: { kind: "command", shell: "bash", cmd: command, targets: [] },
  };
}

/**
 * Classify one shell segment to a gated action, or null. `fullCommand` is the whole
 * (possibly chained) command — used for the preview/targets so the card shows the
 * operator the real thing, not a fragment.
 */
function classifySegment(segment, fullCommand) {
  const normalized = normalizeSegment(segment);
  if (!normalized) return null;
  let best = null;
  for (const tokens of commandForms(tokenize(normalized))) {
    const c = classifyTokens(tokens, segment, fullCommand);
    if (c && (best === null || ACTION_RANK[c.action] > ACTION_RANK[best.action])) best = c;
  }
  return best;
}

/** Leading `NAME=value` shell assignment. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Words that run the rest of their argv as a command (`sudo -u x git push`). */
const WRAPPERS = new Set([
  "env",
  "command",
  "builtin",
  "exec",
  "nohup",
  "time",
  "nice",
  "sudo",
  "doas",
  "timeout",
  "stdbuf",
  "xargs",
  "caffeinate",
  "watch",
]);

/** `tokens` without leading assignments, the command word reduced to its basename. */
function bareCommand(tokens) {
  let i = 0;
  while (i < tokens.length && ASSIGNMENT.test(tokens[i])) i++;
  const rest = tokens.slice(i);
  if (rest.length) rest[0] = path.basename(rest[0]);
  return rest;
}

/**
 * The argv forms one segment may run — the single place every classifier's input is
 * normalised. Leading assignments are dropped and a path-qualified binary reduced to its
 * name (`X=1 /usr/bin/git push` → `git push`). After a wrapper word (compound keywords and
 * `!` count as wrappers), flags, `K=V` and numbers/durations are skipped; the next word is a
 * command candidate. Flag tables would never be complete, so when a flag directly precedes
 * the candidate (it may be that flag's value: `sudo -u root git push`) the next word is a
 * candidate too. Each candidate is unwrapped again; the caller keeps the most severe match.
 */
function commandForms(tokens) {
  const bare = bareCommand(tokens);
  if (!isWrapperWord(bare[0])) return [bare];
  const forms = [bare];
  for (let k = 1; k < bare.length; k++) {
    const w = bare[k];
    if (w.startsWith("-") || ASSIGNMENT.test(w) || DURATION.test(w)) continue;
    forms.push(...commandForms(bare.slice(k)));
    if (!bare[k - 1].startsWith("-")) break;
  }
  return forms;
}

/** `60`, `5s`, `1.5m` — a wrapper's count or duration argument, never a command. */
const DURATION = /^\d+(\.\d+)?[smhd]?$/;

const isWrapperWord = (w) => WRAPPERS.has(w) || COMPOUND_KEYWORDS.has(w) || w === "!";
const isShellRunner = (name) => name === "eval" || OPAQUE_SHELLS.has(name);
const SHELL_C_FLAG = /^-[a-zA-Z]*c[a-zA-Z]*$/;

/**
 * True when a lexed segment had to be unwrapped (assignment, wrapper, nested shell) AND an
 * unwrapped form has a file effect or runs a shell string — its targets aren't parsed by
 * the ownership check, so it is never exempt. `FOO=1 pnpm build` has none: no effect.
 */
function wrappedFileEffect(words) {
  const first = path.basename(words[0] ?? "");
  const wrapped = ASSIGNMENT.test(words[0] ?? "") || isWrapperWord(first) || isShellRunner(first);
  return (
    wrapped &&
    commandForms(words).some(
      (f) =>
        classifyFsCommand(f) !== null ||
        RM_FAMILY_NAMES.has(f[0]) ||
        isRemoteDestroy(f) ||
        f[0] === "eval" ||
        (OPAQUE_SHELLS.has(f[0]) && f.some((a) => SHELL_C_FLAG.test(a))),
    )
  );
}

/** Deepest `bash -c` / `eval` nesting the classifier follows; deeper throws (→ the hook asks). */
const MAX_SHELL_DEPTH = 4;

/**
 * The command strings a segment hands to a shell: `bash|sh|zsh … -c '<string>'` (any
 * flag bundle holding `c`, e.g. `-lc`) and `eval <words…>`, also behind a wrapper
 * (`sudo bash -c …`). Lexed on the WHOLE command so a quoted `&&` inside stays inside.
 * `null` = the command itself can't be lexed (the naive split still classifies it).
 */
function shellStrings(text) {
  const segments = lex(text);
  if (!segments) return null;
  const out = [];
  for (const { words } of segments) {
    for (const form of commandForms(words)) {
      const name = form[0];
      if (name === "eval") out.push(form.slice(1).join(" "));
      else if (OPAQUE_SHELLS.has(name)) {
        const k = form.findIndex((a, i) => i > 0 && SHELL_C_FLAG.test(a));
        if (k !== -1 && form[k + 1] !== undefined) out.push(form[k + 1]);
      }
    }
  }
  return out;
}

/** Classify the gated actions inside `text`'s nested shell strings, previewing `display`. */
function nestedClassifications(text, display, depth) {
  const out = [];
  for (const inner of shellStrings(text) ?? []) {
    if (depth >= MAX_SHELL_DEPTH) throw new Error("shell nesting too deep to classify");
    // A string the lexer can't read can't be judged: it asks.
    if (lex(inner) === null) out.push(enrich("shell.opaque", { command: display }));
    else out.push(...classifyAll(inner, display, depth + 1));
  }
  return out;
}

/** Run the classifier chain on one normalised argv form. */
function classifyTokens(tokens, segment, fullCommand) {
  const git = classifyGit(tokens);
  if (git) {
    const c = enrich(git.action, {
      branch: git.branch,
      branches: git.branches,
      command: fullCommand,
    });
    return git.branches ? { ...c, branches: git.branches } : c;
  }
  const gh = classifyGh(tokens);
  if (gh) return enrich(gh.action, { command: fullCommand });
  const glab = classifyGlab(tokens);
  if (glab) return enrich(glab.action, { command: fullCommand });
  if (isPublish(tokens)) return enrich("deploy", { command: fullCommand, meta: "publish" });
  if (isJiraCreate(tokens)) return enrich("jira.create_issue", { command: fullCommand });
  if (isRemoteDestroy(tokens)) return enrich("delete", { command: fullCommand, remote: true });
  const fsKind = classifyFsCommand(tokens);
  if (fsKind) return enrich(fsKind, { command: fullCommand });
  if (isDestructive(segment, tokens)) return enrich("delete", { command: fullCommand });
  return null;
}

/**
 * Classify a Bash command into the single most severe gated action it performs, or
 * null when nothing is gated (the caller then lets Claude's own permissions decide).
 * Pure and synchronous — exported for unit tests; the hook entry point calls it
 * inside a try/catch so a classifier bug fails CLOSED (an ask), see `main()`.
 */
export function classify(command) {
  let best = null;
  // `shell.opaque` (an unlexable nested string) has no rank of its own (the chat ranks it
  // apart): it counts like `gh.api_write`, an unknown write.
  const rank = (c) => ACTION_RANK[c.action] ?? ACTION_RANK["gh.api_write"];
  for (const c of classifyAll(command)) {
    if (best === null || rank(c) > rank(best)) best = c;
  }
  return best;
}

/**
 * Every gated action a Bash command performs (one entry per gated segment), not just the
 * most severe one — for callers that judge each action against the operator's rules (the
 * chat gate). Not deduplicated here: two pushes share an action and an empty `branch` but
 * differ in `branches`, and dropping one hides its destination (the caller dedups on the
 * full intent). Empty when nothing is gated. `display` is the command the cards preview
 * (the outer one when recursing into a `bash -c` string), `depth` the nesting so far.
 */
export function classifyAll(command, display = command, depth = 0) {
  if (typeof command !== "string" || !command.trim()) return [];
  const text = stripCatHeredocs(command);
  const all = [];
  for (const segment of text.split(/&&|\|\||;|\||\n|&/)) {
    const c = classifySegment(segment.trim(), display);
    if (c) all.push(c);
  }
  all.push(...nestedClassifications(text, display, depth));
  // Redirects are judged on the whole command: the naive split above cuts quotes in half.
  if (classifyRedirectOverwrite(text) && !all.some((a) => a.action === "overwrite")) {
    all.push(enrich("overwrite", { command: display }));
  }
  return all;
}

/** Command-position words that run another command the classifier never sees. */
const OPAQUE_PREFIXES = new Set([
  "env",
  "sudo",
  "doas",
  "command",
  "builtin",
  "exec",
  "eval",
  "xargs",
  "nohup",
  "nice",
  "timeout",
  "time",
  "stdbuf",
  "caffeinate",
  "watch",
  "parallel",
  "source",
  ".",
]);
/** Shells: whatever they run (`-c`, a script, stdin from a pipe) is opaque. */
const OPAQUE_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "csh", "tcsh"]);
/** Interpreters whose `-c` / `-e` runs inline code. */
const INLINE_INTERPRETER = /^(python[\d.]*|node|nodejs|deno|bun|perl|ruby|php|osascript)$/;
/** Flags that only print information (`node --version`), not run code. */
const INFO_FLAG = /^(-V|-v|--version|-h|--help)$/;
const INLINE_FLAG = /^(-[a-zA-Z]*[ceE][a-zA-Z]*|--eval(=.*)?|--print|-p|--command(=.*)?)$/;
/** Shell keywords that open a compound command (its body is not classified). */
const COMPOUND_KEYWORDS = new Set([
  "{",
  "}",
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "for",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "select",
  "function",
  "coproc",
]);
/** Path-qualified gated CLIs (`/usr/bin/git push`) — the classifier keys on the bare name. */
/** Raw network clients: any of them can POST to the local API, so the classifier can't vouch. */
const NETWORK_CLIENTS = new Set(["http", "https", "xh", "nc", "ncat", "socat", "telnet", "ssh"]);
const GATED_CLIS = new Set([
  "git",
  "gh",
  "glab",
  "npm",
  "pnpm",
  "yarn",
  "rm",
  "mv",
  "cp",
  "curl",
  "wget",
]);

/** A curl/wget call that sends a body or a non-GET method. */
function isMutatingHttp(cmd, args) {
  for (let k = 0; k < args.length; k++) {
    const t = args[k];
    if (cmd === "curl") {
      if (/^(-d|--data(-\w+)?|-F|--form(-string)?|-T|--upload-file|--json)(=.*)?$/.test(t))
        return true;
      let m = null;
      if (/^-[a-zA-Z]/.test(t)) {
        // A short-flag bundle (`-sd`, `-sX POST`, `-sXPOST`): the letters before an `X`
        // are flags, what follows it (or the next arg) is the method.
        const xi = t.indexOf("X");
        const flags = xi === -1 ? t.slice(1) : t.slice(1, xi);
        if (/[dFT]/.test(flags)) return true;
        if (xi !== -1) m = t.slice(xi + 1) || args[k + 1] || "";
      } else {
        const method = /^--request(?:=(.*))?$/.exec(t);
        if (method) m = method[1] ?? args[k + 1] ?? "";
      }
      if (m !== null && !["GET", "HEAD"].includes(m.toUpperCase())) return true;
    } else {
      const w = /^--(post-data|post-file|body-data|body-file|method)(?:=(.*))?$/.exec(t);
      if (w) {
        if (w[1] !== "method") return true;
        const m = (w[2] ?? args[k + 1] ?? "").toUpperCase();
        if (m !== "GET" && m !== "HEAD") return true;
      }
    }
  }
  return false;
}

/**
 * Why a shell command is OPAQUE to the classifier, or null. Opaque = it runs code the
 * classifier never sees: a nested shell or `eval`, a command substitution, a wrapper prefix,
 * a compound block, an interpreter's inline code, or a mutating raw HTTP call. Used by the
 * chat gate only (an opaque call always gets a card there); the run gate's {@link classify}
 * unwraps wrappers and `-c` strings itself and only asks `shell.opaque` on what it can't
 * lex. Judged per segment at command position (after `VAR=` assignments), on the
 * heredoc-stripped text so a quoted `cat <<'EOF'` body (markdown with backticks) is data.
 */
export function opaqueShell(command) {
  if (typeof command !== "string" || !command.trim()) return null;
  const text = stripCatHeredocs(command);
  if (/\$\(|`|[<>]\(/.test(text)) return "command substitution";
  if (/\\\r?\n/.test(text)) return "line continuation";
  for (const raw of text.split(/&&|\|\||;|\||\n|&/)) {
    const words = raw.trim().replace(/^[\s(]+/, "");
    const tokens = tokenize(words);
    let i = 0;
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
    const first = tokens[i];
    if (!first) continue;
    // The command word as written: a quote, `$` or `\` in it (`g''it`, `$GIT`) hides the name.
    const rawWords = words.split(/\s+/).filter(Boolean);
    let j = 0;
    while (j < rawWords.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawWords[j])) j++;
    if (/["'$\\]/.test(rawWords[j] ?? "")) return "quoted or expanded command word";
    const name = path.basename(first);
    const args = tokens.slice(i + 1);
    if (COMPOUND_KEYWORDS.has(first)) return `compound command (${first})`;
    if (OPAQUE_PREFIXES.has(name)) return `wrapper (${name})`;
    if (OPAQUE_SHELLS.has(name)) return `nested shell (${name})`;
    if (INLINE_INTERPRETER.test(name)) {
      if (args.some((a) => INLINE_FLAG.test(a))) return `inline code (${name})`;
      // Code on stdin: `python3 - <<'PY'`, `node <<EOF`, `echo … | python3`, `python3 < x.py`.
      const operands = args.filter((a) => !a.startsWith("-"));
      const infoOnly = args.length > 0 && args.every((a) => INFO_FLAG.test(a));
      if (args.includes("-") || /</.test(raw) || (!operands.length && !infoOnly)) {
        return `code on stdin (${name})`;
      }
    }
    if (NETWORK_CLIENTS.has(name)) return `network client (${name})`;
    if ((name === "curl" || name === "wget") && isMutatingHttp(name, args)) {
      return `mutating HTTP call (${name})`;
    }
    if (name === "find" && args.some((a) => /^-(exec|execdir|ok|okdir)$/.test(a))) {
      return "find -exec";
    }
    if (first.includes("/") && GATED_CLIS.has(name)) return `path-qualified ${name}`;
  }
  return null;
}

/**
 * Drop the body of a `cat … <<'DELIM'` heredoc — it is data being written to a
 * file, not shell, so a Python `'-->'` or an `rm` word inside it must not be
 * classified as a command. Only a QUOTED delimiter qualifies (an unquoted body
 * still expands `$(…)`), on a line whose simple command is a plain `cat` (no pipe,
 * no substitution, no quote before it, no trailing `\` continuation): `bash <<EOF`,
 * `cat <<EOF | sh` and `"$(cat <<EOF …)"` all EXECUTE their body, so those stay.
 */
function stripCatHeredocs(command) {
  const lines = command.split("\n");
  const out = [];
  const opener =
    /^\s*(?:[^|`$()"'\n]*(?:&&|;)\s*)?cat\b[^|;&`$()<]*<<(-?)\s*(['"])([A-Za-z_][\w.-]*)\2[^|;&`$()<\\]*$/;
  for (let i = 0; i < lines.length; i++) {
    const m = opener.exec(lines[i]);
    const dash = m?.[1];
    const delim = m?.[3];
    const end = m
      ? lines.findIndex((l, j) => j > i && (dash ? l.replace(/^\t+/, "") : l) === delim)
      : -1;
    if (end === -1) {
      out.push(lines[i]);
      continue;
    }
    // Keep the command, drop the `<<'DELIM'` operator, the body and the delimiter.
    out.push(lines[i].replace(/<<-?\s*(['"])[A-Za-z_][\w.-]*\1/, ""));
    i = end;
  }
  return out.join("\n");
}

// ── Ownership: files the agent created itself ────────────────────────────────
//
// A file this agent session created (it did not exist when the creating command was
// announced) is the agent's own scratch — overwriting, moving or deleting it later
// is Tier 1, not a gate prompt. RunnerCore's intent dir carries a per-session ledger
// (`created-files.json`) of every such path; a directory in it covers everything
// beneath it (files a script wrote into the agent's own dir are its own too).
//
// This is an EXEMPTION from the gate, so every doubt keeps the gate: a target that
// isn't a literal word (`$var`, glob, `~user`, `$(…)`, a symlink leaf), a relative
// path after a `cd`, an effect with no enumerable targets (`find -delete`,
// `git clean`, `xargs rm`, `install`), or anything that pre-existed and is not in
// the ledger → the command is gated exactly as before. The coordination files
// themselves (request/decision/ledger) are never ownable. Known ceiling: a script
// (`python x.py`) can still write the ledger directly — no worse than today, since
// the same script could delete the file without any gate at all.

const COORDINATION_FILES = [REQUEST_FILE, DECISION_FILE, LEDGER_FILE, LOCK_FILE, SHADOW_LOG_FILE];
const FS_ACTIONS = new Set(["delete", "overwrite", "move"]);

/**
 * Quote-aware lexer: split a command into simple commands at unquoted `;` `&` `|`
 * newline `(` `)`, each with its argv `words` and its `>`/`>>`/`&>`/`<>` redirect
 * targets (`null` = a redirect whose target isn't a readable word). Returns `null`
 * on an unterminated quote — the caller then keeps the gate.
 */
function lex(text) {
  const segments = [];
  let seg = { words: [], redirects: [] };
  let word = "";
  let inWord = false;
  let pending = null; // "redirect" | "input" — what the next word belongs to
  const endWord = () => {
    if (inWord) {
      if (pending === "redirect") seg.redirects.push(word);
      else if (pending !== "input") seg.words.push(word);
      pending = null;
    }
    word = "";
    inWord = false;
  };
  const endSeg = () => {
    endWord();
    if (pending === "redirect") seg.redirects.push(null);
    pending = null;
    if (seg.words.length || seg.redirects.length) segments.push(seg);
    seg = { words: [], redirects: [] };
  };
  /** An all-digit word glued to a redirect operator is its fd (`2>`), not an arg. */
  const startOperator = () => {
    if (inWord && /^\d+$/.test(word)) {
      word = "";
      inWord = false;
    } else endWord();
    if (pending === "redirect") seg.redirects.push(null);
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      if (text[i + 1] !== "\n") {
        word += text[i + 1] ?? "";
        inWord = true;
      }
      i++;
      continue;
    }
    if (c === "'") {
      const j = text.indexOf("'", i + 1);
      if (j === -1) return null;
      word += text.slice(i + 1, j);
      inWord = true;
      i = j;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        // Inside double quotes a backslash only escapes $ ` " \ and newline.
        if (text[j] === "\\" && /[$`"\\\n]/.test(text[j + 1] ?? "")) {
          if (text[j + 1] !== "\n") word += text[j + 1];
          j += 2;
          continue;
        }
        word += text[j];
        j++;
      }
      if (j >= text.length) return null;
      inWord = true;
      i = j;
      continue;
    }
    if (c === " " || c === "\t") {
      endWord();
      continue;
    }
    if (c === "#" && !inWord) {
      // A comment runs to end of line — its quotes must not pair with real ones.
      const nl = text.indexOf("\n", i);
      i = (nl === -1 ? text.length : nl) - 1;
      continue;
    }
    if (c === "\n" || c === ";" || c === "|" || c === "(" || c === ")") {
      endSeg();
      continue;
    }
    if (c === "&") {
      if (text[i + 1] !== ">") {
        endSeg();
        continue;
      }
      i++; // `&>` / `&>>` — stdout+stderr to a file
      startOperator();
      if (text[i + 1] === ">") i++;
      pending = "redirect";
      continue;
    }
    if (c === ">") {
      startOperator();
      if (text[i + 1] === ">") i++;
      if (text[i + 1] === "|" || text[i + 1] === "!") i++; // `>|`, zsh `>!` clobber
      if (text[i + 1] === "&") {
        const dup = /^&(\d+|-)/.exec(text.slice(i + 1));
        if (dup) {
          i += dup[0].length; // `2>&1`, `>&-` — fd duplication, not a file
          continue;
        }
        i++; // `>&file` — both streams to a file
      }
      pending = "redirect";
      continue;
    }
    if (c === "<") {
      startOperator();
      if (text[i + 1] === ">") {
        i++; // `<>` opens read-write
        pending = "redirect";
        continue;
      }
      while (text[i + 1] === "<" || text[i + 1] === "-") i++; // `<<`, `<<-`, `<<<`
      pending = "input"; // input file / heredoc delimiter / here-string — not a write
      continue;
    }
    word += c;
    inWord = true;
  }
  endSeg();
  return segments;
}

/**
 * Resolve a literal path word against `cwd` to its canonical absolute path
 * (symlinked ancestors like macOS `/tmp` → `/private/tmp` resolved). `null` when
 * the word isn't a literal path, it's relative with no known cwd, or the leaf is a
 * symlink (deleting the link vs. writing through it can't be told apart here).
 * `firstMissing` is the topmost ancestor that doesn't exist yet — what a create
 * records, so `mkdir -p a/b/c` owns `a` and everything below it.
 */
function resolvePath(word, cwd) {
  // Anything a shell (bash or zsh) could expand, plus `..` — the kernel walks `..`
  // physically through a symlink while `path.resolve` would collapse it lexically.
  if (typeof word !== "string" || !word || /[$`*?[\]{}\n^#()<>!\\]/.test(word)) return null;
  if (word.startsWith("=") || word.split("/").includes("..")) return null;
  let p = word;
  if (p === "~" || p.startsWith("~/")) p = path.join(os.homedir(), p.slice(1));
  if (p.includes("~")) return null;
  if (!path.isAbsolute(p)) {
    if (!cwd) return null;
    p = path.resolve(cwd, p);
  }
  p = path.resolve(p);
  const tail = [];
  let head = p;
  let leaf;
  for (;;) {
    try {
      leaf = lstatSync(head);
      break;
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return null;
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
  if (tail.length === 0 && leaf.isSymbolicLink()) return null;
  let real;
  try {
    real = realpathSync(head);
  } catch {
    return null;
  }
  return {
    abs: path.join(real, ...tail),
    exists: tail.length === 0,
    isDir: tail.length === 0 && leaf.isDirectory(),
    // A second hard link makes "this path's content" someone else's file too.
    sharedInode: tail.length === 0 && !leaf.isDirectory() && leaf.nlink > 1,
    missingDepth: tail.length,
    firstMissing: tail.length ? path.join(real, tail[0]) : null,
  };
}

/** True for a path inside (or equal to) an entry of the ledger. */
function isOwned(abs, ledger) {
  return ledger.some((e) => abs === e || abs.startsWith(e.endsWith(path.sep) ? e : e + path.sep));
}

/**
 * The free-zone roots from `ZIBBY_FREE_DIRS` (`path.delimiter`-separated), each
 * canonicalized like a resolved target so `/tmp` matches `/private/tmp/...`.
 * Missing entries are dropped; an empty list means "no free zone".
 */
function readFreeRoots(env = process.env.ZIBBY_FREE_DIRS) {
  if (!env) return [];
  const roots = [];
  for (const dir of env.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    try {
      roots.push(realpathSync(dir));
    } catch {
      // missing dir — not part of the zone
    }
  }
  return roots;
}

/** The intent dir itself, any ancestor of it, or one of its coordination files. */
function isCoordination(abs, intentDir) {
  const rel = path.relative(abs, intentDir);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return true;
  return COORDINATION_FILES.some((f) => abs === path.join(intentDir, f));
}

/** Positional args of an argv tail: non-flags, everything after `--`, skipping flag values. */
function positionals(args, valueFlags = new Set()) {
  const out = [];
  let flagsDone = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (flagsDone || !a.startsWith("-") || a === "-") out.push(a);
    else if (a === "--") flagsDone = true;
    else if (valueFlags.has(a)) i++;
  }
  return out;
}

/** The flags of an argv tail (up to `--`). */
function flagsOf(args) {
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).filter((a) => a.startsWith("-") && a !== "-");
}

/**
 * True for a sed script made only of plain `s/…/…/flags` commands — no `w`/`W`
 * (write a file), `e` (run a command), `r`/`R` or any other command that touches
 * paths beyond the in-place target.
 */
function isPlainSubstitution(script) {
  let i = 0;
  const n = script.length;
  for (;;) {
    while (i < n && /[\s;]/.test(script[i])) i++;
    if (i >= n) return true;
    if (script[i] !== "s") return false;
    const d = script[i + 1];
    if (!d || /[\s\\]/.test(d)) return false;
    i += 2;
    for (let part = 0; part < 2; part++) {
      while (i < n && script[i] !== d) i += script[i] === "\\" ? 2 : 1;
      if (i >= n) return false;
      i++;
    }
    while (i < n && /[gIip0-9M]/.test(script[i])) i++;
    if (i < n && !/[\s;]/.test(script[i])) return false;
  }
}

/** cp/mv flags whose effect on the written path is fully understood. */
const CP_MV_SAFE_SHORT = /^-[rRfvpaiPLHn]+$/;
const CP_MV_SAFE_LONG = new Set(["--recursive", "--force", "--verbose", "--no-clobber"]);

/**
 * Decide whether a Bash command's gated file effects (overwrite / move / delete)
 * all land on paths this session owns or that don't exist yet, and collect the
 * paths it creates. Pure apart from reading the filesystem — exported for tests.
 * `exempt: false` means "gate as usual"; it is the answer to every doubt.
 * `touchesCoordination` flags a literal write onto the gate's own files.
 */
export function analyzeOwnership(command, { cwd, ledger, intentDir, free = [] }) {
  const creates = [];
  const closed = { exempt: false, creates, touchesCoordination: false };
  if (typeof command !== "string") return closed;
  const text = stripCatHeredocs(command);
  // Command/process substitution, ANSI-C quoting and any heredoc left unstripped
  // (its body is not shell this lexer can read) are beyond this check.
  if (/\$\(|`|\$'|[<>]\(|<<(?!<)/.test(text)) return closed;
  const segments = lex(text);
  if (!segments) return closed;
  // Every dir a relative path could be relative to by now: the start cwd plus each
  // literal `cd` target (a failed `cd x; …` leaves the old one in force). A relative
  // target must be acceptable from all of them. `null` = unknowable (`pushd`, `cd -`).
  let cwds = cwd ? [cwd] : null;
  const resolve = (word) => {
    if (typeof word === "string" && (path.isAbsolute(word) || word.startsWith("~"))) {
      return resolvePath(word, null);
    }
    if (!cwds) return null;
    const all = cwds.map((d) => resolvePath(word, d));
    return all.every(acceptable) ? all.at(-1) : null;
  };
  let exempt = true;
  let touchesCoordination = false;

  function acceptable(r) {
    if (r === null || isCoordination(r.abs, intentDir) || r.sharedInode) return false;
    if (isOwned(r.abs, ledger)) return true;
    // With a free zone, outside it nothing passes — not even a brand-new path.
    return free.length ? isOwned(r.abs, free) : !r.exists;
  }
  /** A path the command overwrites/moves/deletes — must be owned or not exist. */
  const mutates = (r) => {
    if (r && isCoordination(r.abs, intentDir)) touchesCoordination = true;
    if (!acceptable(r)) exempt = false;
  };
  /**
   * A path the command creates — recorded when it doesn't exist yet and its parent
   * does (a write into a missing dir fails); `parents` for `mkdir -p`.
   */
  const records = (r, parents = false) => {
    if (!r) return;
    if (isCoordination(r.abs, intentDir)) touchesCoordination = true;
    if (r.exists || !(parents || r.missingDepth === 1)) return;
    if (!isCoordination(r.firstMissing, intentDir)) creates.push(r.firstMissing);
  };
  /** cp/mv destination(s): `dest/<basename>` per source when dest is an existing dir. */
  const destinations = (sources, destWord) => {
    const d = resolve(destWord);
    if (!d || !d.isDir) return [d];
    return sources.map((s) => resolve(path.join(destWord, path.basename(s))));
  };

  for (const { words, redirects } of segments) {
    for (const target of redirects) {
      if (target === "/dev/null" || target === "/dev/stdout" || target === "/dev/stderr") continue;
      const r = resolve(target);
      mutates(r);
      records(r);
    }
    if (!words.length) continue;
    // An unwrapped form (`X=1 mv`, `sudo mv`, `bash -c 'mv …'`) is judged by the
    // classifier, but its targets aren't parsed here: never exempt.
    if (wrappedFileEffect(words)) exempt = false;
    const cmd = path.basename(words[0]);
    const args = words.slice(1);
    const flags = flagsOf(args);

    if (/^(pushd|popd)$/.test(cmd)) cwds = null;
    if (cmd === "cd" && cwds) {
      const dest = positionals(args);
      const resolved =
        dest.length === 1 && dest[0] !== "-" ? cwds.map((d) => resolvePath(dest[0], d)) : [null];
      // A not-yet-existing target is fine: `mkdir -p x && cd x` resolves the same.
      const ok = resolved.every((r) => r && (r.isDir || !r.exists));
      cwds = ok ? [...new Set([...cwds, ...resolved.map((r) => r.abs)])] : null;
    }

    // A cluster/cloud delete names no local path — nothing here can own it.
    if (isRemoteDestroy(words)) exempt = false;
    const rmAt = words.findIndex((w) => RM_FAMILY_NAMES.has(path.basename(w)));
    if (rmAt !== -1) {
      const targets = positionals(words.slice(rmAt + 1));
      // Only a plain `rm …` names its own targets: `xargs rm`, `git -C x rm`,
      // `find -exec rm`, `env -C x rm` get them (or their cwd) from elsewhere.
      if (rmAt !== 0 || !targets.length) exempt = false;
      targets.forEach((t) => mutates(resolve(t)));
    }
    if (cmd === "find" && words.includes("-delete")) {
      // The start points are the deleted set's roots: after -H/-L/-P, before the expression.
      let i = 1;
      while (/^-[HLP]$/.test(words[i] ?? "")) i++;
      const roots = [];
      for (; i < words.length && !/^[-(!]/.test(words[i]); i++) roots.push(words[i]);
      (roots.length ? roots : ["."]).forEach((t) => mutates(resolve(t)));
    } else if (words[0] === "git" && words[1] === "clean") {
      mutates(resolve("."));
    } else if (words.includes("-delete") || (words.includes("git") && words.includes("clean"))) {
      exempt = false; // implicit target set
    }

    if (cmd === "cp" || cmd === "mv") {
      const pos = positionals(args);
      const known = flags.every((f) => CP_MV_SAFE_SHORT.test(f) || CP_MV_SAFE_LONG.has(f));
      // BSD `cp -R src/ dest` copies src's CONTENTS into dest, not dest/src.
      if (!known || pos.slice(0, -1).some((s) => s.endsWith("/") || s.endsWith("/."))) {
        exempt = false;
      } else if (pos.length >= 2) {
        const sources = pos.slice(0, -1);
        const dests = destinations(sources, pos.at(-1));
        dests.forEach((r) => mutates(r));
        if (cmd === "mv") {
          const srcs = sources.map(resolve);
          srcs.forEach(mutates);
          // A moved file stays ours only if what was moved was ours.
          if (srcs.every((r) => r && r.exists && isOwned(r.abs, ledger))) {
            dests.forEach((r) => records(r));
          }
        } else dests.forEach((r) => records(r));
      }
    } else if (cmd === "tee") {
      const appends = flags.some((f) => f === "-a" || f === "--append");
      for (const t of positionals(args)) {
        const r = resolve(t);
        if (!appends) mutates(r);
        records(r);
      }
    } else if (cmd === "sed" && flags.some((f) => /^-i/.test(f) || f === "--in-place")) {
      const scripts = [];
      const files = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "-e" || a === "--expression") scripts.push(args[++i] ?? "");
        else if (a.startsWith("--expression=")) scripts.push(a.slice("--expression=".length));
        else if (a === "-f" || a.startsWith("--file"))
          exempt = false; // script from a file
        else if (a === "-i" && args[i + 1] === "")
          i++; // BSD `sed -i '' …`
        else if (a === "-l") i++;
        else if (/^-[^-]*[ef]/.test(a))
          exempt = false; // `-ne 's/…/'` — script glued to a cluster
        else if (!a.startsWith("-") || a === "-") files.push(a);
      }
      if (!scripts.length) scripts.push(files.shift() ?? "");
      if (!files.length || !scripts.every(isPlainSubstitution)) exempt = false;
      files.forEach((t) => mutates(resolve(t)));
    } else if (cmd === "truncate") {
      const noCreate = flags.some((f) => f === "-c" || f === "--no-create");
      for (const t of positionals(args, new Set(["-s", "--size", "-r", "--reference"]))) {
        const r = resolve(t);
        mutates(r);
        if (!noCreate) records(r);
      }
    } else if (cmd === "dd") {
      for (const a of args) {
        if (!a.startsWith("of=")) continue;
        const r = resolve(a.slice(3));
        mutates(r);
        records(r);
      }
    } else if (cmd === "install") {
      exempt = false; // -d/-t/-D forms — destination not worth parsing
    } else if (cmd === "mkdir") {
      const parents = flags.some((f) => /^-[^-]*p/.test(f) || f === "--parents");
      positionals(args, new Set(["-m", "--mode"])).forEach((t) => records(resolve(t), parents));
    } else if (cmd === "touch" && !flags.some((f) => /^-[^-]*c/.test(f) || f === "--no-create")) {
      positionals(args, new Set(["-r", "-t", "-d", "--reference", "--date"])).forEach((t) =>
        records(resolve(t)),
      );
    }
  }
  return { exempt, creates, touchesCoordination };
}

/**
 * Read the session's ledger. It must be a plain, singly-linked file — a symlink or
 * a hard link means someone other than the hook can rewrite it, so it counts as
 * empty. Malformed entries, or ones pointing at the intent dir, are dropped.
 */
function readLedger(ledgerPath, intentDir) {
  try {
    const st = lstatSync(ledgerPath);
    if (!st.isFile() || st.nlink !== 1) return [];
    const raw = JSON.parse(readFileSync(ledgerPath, "utf8"));
    return Array.isArray(raw)
      ? raw.filter(
          (e) => typeof e === "string" && path.isAbsolute(e) && !isCoordination(e, intentDir),
        )
      : [];
  } catch {
    return [];
  }
}

/**
 * Where a Write/Edit `file_path` actually lands: the realpath when it exists
 * (following a symlink leaf), else the realpath of its deepest existing ancestor
 * plus the rest. `null` when it can't be told (relative with no cwd, dangling link).
 */
function landingPath(filePath, cwd) {
  if (typeof filePath !== "string" || !filePath) return null;
  if (!path.isAbsolute(filePath) && !cwd) return null;
  let head = path.resolve(cwd ?? "/", filePath);
  const tail = [];
  for (;;) {
    try {
      return path.join(realpathSync(head), ...tail);
    } catch {
      try {
        lstatSync(head);
        return null; // exists but realpath fails — a dangling symlink
      } catch {
        const parent = path.dirname(head);
        if (parent === head) return null;
        tail.unshift(path.basename(head));
        head = parent;
      }
    }
  }
}

/**
 * Apply the ownership ledger to one PreToolUse event: record what a Bash/Write call
 * creates, and lift the gate (→ `null`) from a file-effect request whose every
 * target is the session's own. A write aimed at a coordination file returns a
 * `deny` marker — the ledger and the gate files are off-limits to the agent.
 * The ledger is only written for a call that runs without asking (a Write, or a
 * Bash command with no remaining request): a gated create the operator later
 * denies must not leave an "owned" path behind.
 */
function applyOwnership(input, request, intentDirEnv) {
  const intentDir = realpathSync(intentDirEnv);
  const ledgerPath = path.join(intentDir, LEDGER_FILE);
  const ledger = readLedger(ledgerPath, intentDir);
  const free = readFreeRoots();
  let creates = [];
  let result = request;
  const tool = input?.tool_name;
  if (tool === "Write" || tool === "Edit") {
    // An unknowable landing spot (a dangling symlink would CREATE its target) is
    // denied along with the coordination files themselves.
    const landing = landingPath(input?.tool_input?.file_path, input?.cwd);
    if (landing === null || isCoordination(landing, intentDir)) return { deny: true };
    if (free.length && !isOwned(landing, free) && !isOwned(landing, ledger)) {
      return outsideWriteRequest(tool, landing);
    }
    const r = tool === "Write" ? resolvePath(input?.tool_input?.file_path, input?.cwd) : null;
    if (r && !r.exists && !isCoordination(r.firstMissing, intentDir)) creates = [r.firstMissing];
  } else if (tool === "Bash") {
    const analysis = analyzeOwnership(input?.tool_input?.command, {
      cwd: input?.cwd,
      ledger,
      intentDir,
      free,
    });
    if (analysis.touchesCoordination) return { deny: true };
    if (request && FS_ACTIONS.has(request.action) && analysis.exempt) result = null;
    if (result === null) creates = analysis.creates;
  }
  const fresh = [...new Set(creates)].filter((p) => !isOwned(p, ledger));
  if (fresh.length) writeFileSync(ledgerPath, JSON.stringify([...ledger, ...fresh]), "utf8");
  return result;
}

/** A Write/Edit landing outside the free zone — asked like a Bash overwrite. */
function outsideWriteRequest(tool, landing) {
  return {
    action: "overwrite",
    context: JSON.stringify({
      riskType: "mazani",
      summary: `Zapsat soubor mimo projekt: ${landing}`,
      consequence: "Agent zapisuje mimo repozitář projektu a dočasné složky.",
      preview: { kind: "command", shell: "bash", cmd: `${tool} ${landing}`, targets: [landing] },
    }),
  };
}

/**
 * Bound on the delegated-prompt excerpt carried into the `agent.delegate` intent's
 * `context`. Kept short: unlike a Bash intent's `context` (a JSON display blob),
 * this `context` is a plain string the gate ALSO matches on (`MatchCondition` type
 * `"context"`), so it must stay a short, meaningful excerpt — not the whole prompt.
 */
const TASK_CONTEXT_CHARS = 200;

/**
 * Classify a `Task` tool call (the Agent tool's delegation — one subagent handoff)
 * into an `agent.delegate` intent. `subagent_type` becomes the intent's `scope` (so
 * an operator's gate rule can target one subagent, e.g. `scope: "cleaner*"`); the
 * delegated prompt (or, failing that, its `description`) is truncated into
 * `context` so the approval card shows what was actually asked of the subagent.
 * Every `Task` call classifies to SOMETHING (never null) — Fáze 2a's point is that
 * every handoff goes through the same gate protocol as a destructive Bash command,
 * even though the default decision (no floor rule for `agent.delegate`) is allow.
 */
export function classifyTask(toolInput) {
  const input = toolInput && typeof toolInput === "object" ? toolInput : {};
  const scope = typeof input.subagent_type === "string" ? input.subagent_type : undefined;
  const prompt =
    typeof input.prompt === "string"
      ? input.prompt
      : typeof input.description === "string"
        ? input.description
        : "";
  const context =
    prompt.length > TASK_CONTEXT_CHARS ? `${prompt.slice(0, TASK_CONTEXT_CHARS)}…` : prompt;
  return {
    action: "agent.delegate",
    ...(scope ? { scope } : {}),
    ...(context ? { context } : {}),
  };
}

/**
 * ZibbyOS's own in-process MCP servers (they gate themselves server-side; the
 * run's `ask_operator` is handled before this). Exactly the seeded ids, not a `zibby-`
 * prefix or a loopback URL: an operator-registered `zibby-foo` or a third-party server
 * behind a loopback proxy is still gated (fail closed). Mirrors ENTITY/KB/RUN_MCP_SERVER_ID.
 */
export const BUILTIN_MCP_SERVERS = new Set(["zibby-entities", "zibby-kb", "zibby-run"]);

/** Server id as it appears in a tool name (Claude and opencode replace other chars with `_`). */
const toolNameId = (id) => id.replace(/[^a-zA-Z0-9_-]/g, "_");

/**
 * the run's ZibbyOS-registry MCP servers (enabled rows of
 * `McpServersStorageService` mounted into this run), from argv[3]: a comma list baked
 * into the hook command by the API (`--settings` on claude, the gate plugin's spawn on
 * opencode) — never from env or a file the agent could write. Their calls keep the
 * the earlier behaviour (not classified); the operator's registration is the trust decision.
 */
export function registryServers(arg = process.argv[3]) {
  return new Set(
    String(arg ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map(toolNameId),
  );
}

/** Verbs that make a tool read-only — only as the first or second word of its name. */
const MCP_READ_VERBS = new Set([
  "get",
  "list",
  "search",
  "read",
  "fetch",
  "find",
  "view",
  "describe",
  "query",
  "lookup",
  "show",
  "count",
  "retrieve",
]);

/** Read-only tools whose names the verb rule can't see (Playwright inspection, context7's lookup). */
const MCP_READ_NAMES = new Set([
  "browser_snapshot",
  "browser_take_screenshot",
  "browser_console_messages",
  "browser_network_requests",
  "resolve_library_id",
]);

/** Any of these anywhere in a tool name makes it a write, whatever else it says. */
const MCP_WRITE_WORDS = new Set(
  (
    "create update delete remove destroy destructive purge erase wipe trash send post write " +
    "edit set add put patch merge move rename upload publish run execute exec eval evaluate " +
    "invoke call click type fill press navigate drag drop select hover install uninstall " +
    "invite archive label mark reply comment draft schedule cancel approve reject pay payment " +
    "charge refund transfer payout purchase buy checkout grant revoke share sync import " +
    "trigger start stop kill restart deploy push close open assign unassign upsert insert " +
    "modify save submit apply enable disable use generate transition subscribe unsubscribe " +
    "follow unfollow react pin unpin star join leave kick ban mute login logout auth reset " +
    "clear revert rollback restore lock unlock resolve reopen forward notify mention unsafe"
  ).split(" "),
);

/** Never-rule-like tool names keep their existing action (and its floor rule), first hit wins. */
const MCP_ACTION_WORDS = [
  ["pr.merge", (w) => w.has("merge") && ["pull", "pr", "mr", "branch"].some((x) => w.has(x))],
  [
    "payment",
    (w) => ["pay", "payment", "charge", "refund", "transfer", "payout"].some((x) => w.has(x)),
  ],
  ["purchase", (w) => ["purchase", "buy", "checkout"].some((x) => w.has(x))],
  [
    "delete",
    (w) =>
      ["delete", "remove", "destroy", "destructive", "purge", "erase", "wipe", "trash"].some((x) =>
        w.has(x),
      ),
  ],
  ["deploy", (w) => w.has("deploy")],
  [
    "send_email",
    (w, server) =>
      w.has("send") && ["email", "mail", "gmail", "outlook"].some((x) => w.has(x) || server.has(x)),
  ],
];

const MCP_RISK = { "pr.merge": "push", payment: "platba", purchase: "platba", delete: "mazani" };

/** `getJiraIssue` / `slack_read-channel` → `["get","jira","issue"]` / `["slack","read","channel"]`. */
const words = (name) =>
  String(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());

/** Read-only by name: a read verb as the first or second word and no write word anywhere. */
export function isReadOnlyMcpTool(tool) {
  const w = words(tool);
  if (MCP_READ_NAMES.has(w.join("_"))) return true;
  return w.slice(0, 2).some((x) => MCP_READ_VERBS.has(x)) && !w.some((x) => MCP_WRITE_WORDS.has(x));
}

/** A compact, bounded rendering of the call's arguments for the approval card. */
function mcpArgs(toolInput) {
  let text = "";
  try {
    text = JSON.stringify(toolInput ?? {}) ?? "";
  } catch {
    text = "(unreadable arguments)";
  }
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

/**
 * classify an `mcp__<server>__<tool>` call (any engine; the opencode plugin maps
 * its MCP calls to this name). ZibbyOS's own servers and the run's registry servers
 * (`registry`, see {@link registryServers}) → `null` (unchanged). Read-only by
 * name → `mcp.read` (floor `notify`). Never-rule-like names → their existing action
 * (`pr.merge`, `payment`, `purchase`, `delete`, `deploy`, `send_email`). Everything else
 * → `mcp.write` (floor `ask`). A name that doesn't parse is `mcp.write` (fail closed).
 * `scope` = the server id and `tool` = the full tool name, so a gate rule can target one.
 */
export function classifyMcp(toolName, toolInput, registry = new Set()) {
  const rest = String(toolName).slice("mcp__".length);
  const cut = rest.indexOf("__");
  const server = cut > 0 ? rest.slice(0, cut) : "";
  const tool = cut > 0 ? rest.slice(cut + 2) : "";
  if (server && (BUILTIN_MCP_SERVERS.has(server) || registry.has(server))) return null;
  const args = mcpArgs(toolInput);
  const label = server && tool ? `${server} · ${tool}` : String(toolName);
  const base = {
    tool: String(toolName),
    ...(server ? { scope: server } : {}),
  };
  if (tool && isReadOnlyMcpTool(tool)) {
    return {
      action: "mcp.read",
      ...base,
      context: JSON.stringify({ riskType: "odeslani", summary: `Čtení přes MCP: ${label}` }),
    };
  }
  const w = new Set(words(tool || rest));
  const serverWords = new Set(words(server));
  const mapped = MCP_ACTION_WORDS.find(([, test]) => test(w, serverWords))?.[0];
  const action = tool && mapped ? mapped : "mcp.write";
  return {
    action,
    ...base,
    context: JSON.stringify({
      riskType: MCP_RISK[action] ?? "odeslani",
      summary: `Zápis přes MCP: ${label}`,
      consequence: `Nástroj ${tool || toolName} na serveru ${server || "?"} provede akci mimo běh (zápis, odeslání nebo změnu).`,
      preview: { kind: "command", shell: "mcp", cmd: `${label} ${args}`, targets: [] },
    }),
  };
}

/** The fail-closed request for an MCP call the classifier could not handle. */
export function unclassifiedMcpRequest(toolName) {
  return {
    action: "mcp.write",
    tool: String(toolName ?? ""),
    context: JSON.stringify({
      riskType: "odeslani",
      summary: `Nezařazené volání MCP: ${String(toolName ?? "?")}`,
      consequence: "Gate volání nedokázal zařadit, proto se ptá.",
    }),
  };
}

const isMcpCall = (input) =>
  typeof input?.tool_name === "string" && input.tool_name.startsWith("mcp__");

/**
 * Classify a PreToolUse event into the `intent-request.json` payload, or `null`
 * when nothing is gated (Bash's classifier fell through — the caller then lets
 * Claude's own permissions decide; every `Task` call always classifies to
 * something, see {@link classifyTask}). Pure and synchronous, called inside a
 * try/catch by `main()` so a classifier bug fails CLOSED: `shell.opaque` (ask) for
 * Bash/Task, `mcp.write` (ask) for an MCP call.
 */
export function classifyEvent(input, registry = new Set()) {
  if (input?.tool_name === "Bash") {
    const cls = classify(input?.tool_input?.command ?? "");
    return cls ? intentOf(cls) : null;
  }
  return classifyNonBashEvent(input, registry);
}

/** The intent shape of one classified Bash action. */
export function intentOf(cls) {
  return {
    action: cls.action,
    ...(cls.branch ? { branch: cls.branch } : {}),
    ...(cls.branches ? { branches: cls.branches } : {}),
    context: JSON.stringify({
      riskType: cls.riskType,
      summary: cls.summary,
      consequence: cls.consequence,
      preview: cls.preview,
    }),
  };
}

function classifyNonBashEvent(input, registry) {
  if (input?.tool_name === "Task") return classifyTask(input?.tool_input);
  // An agent's question to the operator always goes through the gate (a locked
  // ask:human floor) — even an empty one, so the tool can never answer itself.
  if (input?.tool_name === "mcp__zibby-run__ask_operator") {
    const q =
      String(input?.tool_input?.question ?? "")
        .trim()
        .slice(0, 2000) || "(empty question)";
    return {
      action: "operator.question",
      context: JSON.stringify({
        riskType: "question",
        summary: q,
        consequence: "The run waits for your answer.",
      }),
    };
  }
  if (isMcpCall(input)) return classifyMcp(input.tool_name, input?.tool_input, registry);
  return null;
}

// Operator-only surface (Laws 1 & 4): deciding an approval is the operator's alone.
// ponytail: substring/path match, not a parser — catches every HTTP client by URL path
// and every tool by the token directory. Against URL obfuscation (an agent assembling
// the path at runtime) the API guard's 401 still holds; against an obfuscated READ of
// the token (cd + relative path, a glob, a node one-liner) nothing here does — see
// "Known ceiling" in docs/api/approvals.md. The token env var is stripped from agent
// processes (not matched here), so repo code that merely mentions "operator-token"
// stays greppable. This is the early, explainable denial.
const APPROVAL_DECIDE = /\/api\/approvals\/[^\s/'"]+\/(approve|reject|revise|answer)\b/i;
/** The operator's blackboard writes: an agent must not post an "operator answer" (GETs pass). */
const BOARD_OPERATOR_WRITE =
  /\/api\/blackboard\/(?:threads\/[^\s/'"]+\/replies|records\/[^\s/'"]+\/(?:resolve|promote))\b/i;
const OPERATOR_SECRET = /\.config\/zibby(\/|\b)/i;
/** Collapse `//` and `/./` so `~/.config//zibby` / `~/.config/./zibby` still match. */
const squash = (text) => text.replace(/\/(?:\.?\/)+/g, "/");
export function touchesOperatorOnly(command) {
  const text = squash(String(command ?? ""));
  return (
    APPROVAL_DECIDE.test(text) || BOARD_OPERATOR_WRITE.test(text) || OPERATOR_SECRET.test(text)
  );
}

/** Realpath of `p`, or null when it doesn't exist / can't be resolved. */
function realOrNull(p) {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

/**
 * A tool's path field (Read/Write/…), resolved against the call's cwd and through
 * symlinks, lands in the operator token dir — even via a symlinked parent or a
 * symlinked `~/.config` that realpaths somewhere the text match can't see.
 */
export function pathTouchesOperatorOnly(value, cwd) {
  if (typeof value !== "string" || !value) return false;
  if (touchesOperatorOnly(value)) return true;
  let p = value;
  if (p === "~" || p.startsWith("~/")) p = path.join(os.homedir(), p.slice(1));
  const abs = path.resolve(typeof cwd === "string" && cwd ? cwd : process.cwd(), p);
  if (touchesOperatorOnly(abs)) return true;
  const real = realOrNull(abs);
  if (!real) return false;
  if (touchesOperatorOnly(real)) return true;
  const secretDir = realOrNull(path.join(os.homedir(), ".config", "zibby"));
  return !!secretDir && (real === secretDir || real.startsWith(secretDir + path.sep));
}

// Stored secrets under the data dir (security audit leads 8/9): integration, MCP, AI-provider
// and project credentials, the run/KB bearers in `.secrets` and the chat dir (live chat MCP
// bearers). RunnerCore pins their resolved paths in `ZIBBY_SECRET_DIRS`; without it (tests,
// non-RunnerCore callers) nothing extra is denied. ponytail: text/path matching, a CEILING,
// not a boundary — an obfuscated path (a variable, a glob, `cd` then a relative name, a script
// that builds the path) slips past it. The boundary is the macOS agent sandbox
// (shared/agent-sandbox.ts), which denies the same dirs at the OS level; with it off
// (`ZIBBY_AGENT_SANDBOX=0`, non-macOS) this check is all there is. See "Known ceiling" in
// docs/api/approvals.md.
function secretRoots(env = process.env.ZIBBY_SECRET_DIRS) {
  if (!env) return [];
  const roots = new Set();
  for (const dir of env.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    roots.add(path.resolve(dir));
    const real = realOrNull(dir);
    if (real) roots.add(real);
  }
  return [...roots];
}

/** `p` is `root` or inside it; case-insensitive (the macOS fs is). */
function inside(p, root) {
  const a = p.toLowerCase();
  const b = root.toLowerCase();
  return a === b || a.startsWith(b + path.sep);
}

/** A path field (resolved against the call's cwd and through symlinks) lands in a secret dir. */
export function pathTouchesStoredSecret(value, cwd, roots = secretRoots()) {
  if (typeof value !== "string" || !value || !roots.length) return false;
  let p = value;
  if (p === "~" || p.startsWith("~/")) p = path.join(os.homedir(), p.slice(1));
  const abs = path.resolve(typeof cwd === "string" && cwd ? cwd : process.cwd(), p);
  const real = realOrNull(abs);
  return roots.some((r) => inside(abs, r) || (!!real && inside(real, r)));
}

/** A Grep/Glob search root that contains a secret dir (a recursive search would read it). */
function searchReachesStoredSecret(value, cwd, roots = secretRoots()) {
  if (typeof value !== "string" || !value || !roots.length) return false;
  let p = value;
  if (p === "~" || p.startsWith("~/")) p = path.join(os.homedir(), p.slice(1));
  const abs = path.resolve(typeof cwd === "string" && cwd ? cwd : process.cwd(), p);
  const real = realOrNull(abs) ?? abs;
  return roots.some((r) => inside(r, abs) || inside(r, real));
}

/**
 * Free text (a Bash command, a glob pattern) names a secret dir: its absolute path or its
 * `~/…`, `$HOME/…`, `${HOME}/…` form after dropping quotes and backslash escapes, or any word
 * that resolves (against `cwd`, through symlinks) into one.
 */
export function touchesStoredSecret(text, cwd, roots = secretRoots()) {
  if (typeof text !== "string" || !text || !roots.length) return false;
  const plain = squash(text.replace(/\\(.)/g, "$1").replace(/['"]/g, ""));
  const lower = plain.toLowerCase();
  const home = os.homedir();
  const forms = roots.flatMap((r) => {
    if (!inside(r, home) || r.toLowerCase() === home.toLowerCase()) return [r];
    const rest = r.slice(home.length);
    return [r, `~${rest}`, `$HOME${rest}`, `\${HOME}${rest}`];
  });
  if (forms.some((f) => lower.includes(f.toLowerCase()))) return true;
  return plain
    .split(/[\s;&|<>()=]+/)
    .some((w) => w && !w.startsWith("-") && pathTouchesStoredSecret(w, cwd, roots));
}

/** The call reads (or writes) a stored secret: Bash text, path fields, search roots, patterns. */
function touchesStoredSecretCall(input) {
  const tool = input?.tool_name;
  const i = input?.tool_input ?? {};
  const cwd = input?.cwd;
  if (tool === "Bash") return touchesStoredSecret(i.command, cwd);
  if (!OPERATOR_ONLY_FIELDS[tool]) return false;
  if (["file_path", "path"].some((f) => pathTouchesStoredSecret(i[f], cwd))) return true;
  if (tool !== "Read" && tool !== "Grep" && tool !== "Glob") return false;
  return searchReachesStoredSecret(i.path, cwd) || touchesStoredSecret(i.pattern, cwd);
}

const OPERATOR_ONLY_FIELDS = {
  Bash: ["command"],
  Read: ["file_path", "path", "pattern"],
  Grep: ["file_path", "path", "pattern"],
  Glob: ["file_path", "path", "pattern"],
  Write: ["file_path", "content"],
  Edit: ["file_path", "new_string"],
};
/** Fields that name a filesystem path (normalised + realpath'd before matching). */
const PATH_FIELDS = new Set(["file_path", "path"]);

/** Emit a PreToolUse decision and exit. `allow` overrides dontAsk; `deny` blocks. */
function decide(permissionDecision, reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision,
        permissionDecisionReason: reason,
      },
    }),
  );
  process.exit(0);
}

/**
 * Block until a decision for THIS request (`nonce`) lands, or the deadline passes. A
 * decision with a missing/wrong nonce (stale, pre-planted) or an unreadable one is removed
 * and ignored; writers write atomically, so a torn read is not a real decision.
 * Ceiling: the agent runs as the same OS user, so this binds a decision to a request but
 * does not authenticate its writer (that needs the OS sandbox).
 */
function waitForDecision(decisionFile, deadlineMs, nonce) {
  const startedAt = Date.now();
  for (;;) {
    if (existsSync(decisionFile)) {
      let parsed = null;
      try {
        parsed = JSON.parse(readFileSync(decisionFile, "utf8"));
      } catch {
        // unreadable → ignored below
      }
      rmSync(decisionFile, { force: true });
      if (parsed?.nonce === nonce) return parsed.decision === "allow" ? "allow" : "deny";
    }
    if (Date.now() - startedAt >= deadlineMs) return "timeout";
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POLL_MS);
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

/**
 * Take the run's gate lock (`intent.lock`, holding this hook's pid), waiting while
 * another hook of the same run holds it. A lock whose holder died is taken over.
 * Released on exit (every `decide` exits). `false` = the deadline passed first.
 * ponytail: stale-lock takeover has a small read-then-remove race between two waiters;
 * the loser just waits for the next poll, it never skips the gate.
 */
export function acquireGateLock(dir, deadlineMs) {
  const file = path.join(dir, LOCK_FILE);
  const startedAt = Date.now();
  for (;;) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" });
      process.on("exit", () => rmSync(file, { force: true }));
      return true;
    } catch (e) {
      if (e?.code !== "EEXIST") return true; // can't lock (odd fs) → old single-slot behaviour
    }
    let holder = NaN;
    try {
      holder = Number(readFileSync(file, "utf8"));
    } catch {
      continue; // released between the two calls
    }
    // An empty file is a holder mid-write: alive.
    if (Number.isInteger(holder) && holder > 0 && !pidAlive(holder)) {
      rmSync(file, { force: true });
      continue;
    }
    if (Date.now() - startedAt >= deadlineMs) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POLL_MS);
  }
}

/**
 * GitHub-usage audit (best-effort, never throws, never affects gating): one NDJSON line
 * per `gh`/`glab` Bash segment in `$ZIBBY_GH_AUDIT_DIR`. PreToolUse, so intent only.
 */
function auditGhSegments(input) {
  try {
    const dir = process.env.ZIBBY_GH_AUDIT_DIR;
    const command = input?.tool_input?.command;
    if (!dir || process.env.ZIBBY_GH_AUDIT === "0" || input?.tool_name !== "Bash") return;
    if (typeof command !== "string") return;
    const segments = lex(stripCatHeredocs(command));
    if (!segments) return;
    const lines = [];
    for (const { words } of segments) {
      const cli = path.basename(words[0] ?? "");
      if (cli !== "gh" && cli !== "glab") continue;
      const args = words.slice(1);
      const scrubbed = args.map((a, i) =>
        a.startsWith("query=") && /^(-f|-F|--field|--raw-field)$/.test(args[i - 1] ?? "")
          ? a.slice(0, 120)
          : a,
      );
      const tokens = [cli, ...args];
      lines.push(
        JSON.stringify({
          ts: new Date().toISOString(),
          pid: process.pid,
          src: "agent-gh",
          cli,
          args: scrubbed,
          intentDir: process.env.ZIBBY_INTENT_DIR,
          cwd: input.cwd,
          sessionId: input.session_id,
          action: (cli === "gh" ? classifyGh(tokens) : classifyGlab(tokens))?.action ?? null,
        }),
      );
    }
    if (!lines.length) return;
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      path.join(dir, `github-api-${new Date().toISOString().slice(0, 10)}.ndjson`),
      `${lines.join("\n")}\n`,
    );
  } catch {
    // audit only
  }
}

/** The ask for a Bash/Task call the classifier threw on (fails closed, like the opaque path). */
function unclassifiableRequest(input) {
  const cmd = String(input?.tool_input?.command ?? input?.tool_name ?? "");
  return {
    action: "shell.opaque",
    context: JSON.stringify({
      riskType: "mazani",
      summary: `Příkaz se nepodařilo zařadit: ${commandFact(cmd)}`,
      consequence: "Gate příkaz nedokázal zařadit, proto se ptá.",
      preview: { kind: "command", shell: "bash", cmd, targets: [] },
    }),
  };
}

/**
 * Shadow log (best-effort, never throws, never affects the decision): one NDJSON line per
 * Bash call that ended unclassified, in `$ZIBBY_INTENT_DIR`, so the operator can judge from
 * real data whether "unknown Bash asks" is affordable.
 */
function logUnclassifiedBash(command) {
  try {
    const dir = process.env.ZIBBY_INTENT_DIR;
    if (!dir || typeof command !== "string") return;
    const argv0 = (lex(stripCatHeredocs(command)) ?? []).map((s) =>
      path.basename(s.words[0] ?? ""),
    );
    appendFileSync(
      path.join(dir, SHADOW_LOG_FILE),
      `${JSON.stringify({ ts: new Date().toISOString(), argv0, command: command.slice(0, 300) })}\n`,
    );
  } catch {
    // shadow log only
  }
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    input = undefined;
  }
  // An event the hook can't read could be anything: fail closed.
  if (!input || typeof input !== "object" || typeof input.tool_name !== "string") {
    decide("deny", "The gate could not read this tool call — denied fail-safe.");
  }

  auditGhSegments(input);

  const fields = OPERATOR_ONLY_FIELDS[input?.tool_name] ?? [];
  if (
    fields.some((f) =>
      input?.tool_name !== "Bash" && PATH_FIELDS.has(f)
        ? pathTouchesOperatorOnly(input?.tool_input?.[f], input?.cwd)
        : touchesOperatorOnly(input?.tool_input?.[f]),
    )
  ) {
    decide(
      "deny",
      "Approvals are decided by the operator only — agents cannot call the approvals API or read the operator token.",
    );
  }
  if (touchesStoredSecretCall(input)) {
    decide(
      "deny",
      "ZibbyOS stored secrets (integration, MCP, AI-provider and project credentials, chat and run bearers) are off limits to agents.",
    );
  }

  // A cleanly unclassified Bash command, or a non-Bash/Task tool, falls through to Claude's
  // own permissions. A classifier EXCEPTION fails closed: Bash/Task ask (`shell.opaque`),
  // an MCP call asks as `mcp.write`.
  let request = null;
  try {
    request = classifyEvent(input, registryServers());
    if (request === null && input.tool_name === "Bash") {
      logUnclassifiedBash(input?.tool_input?.command);
    }
  } catch {
    if (isMcpCall(input)) request = unclassifiedMcpRequest(input.tool_name);
    else if (input.tool_name === "Bash" || input.tool_name === "Task") {
      request = unclassifiableRequest(input);
    }
  }
  // The ownership ledger only ever LIFTS a gate, so it fails CLOSED: on any error
  // the classified request stands unchanged.
  if (process.env.ZIBBY_INTENT_DIR) {
    try {
      const owned = applyOwnership(input, request, process.env.ZIBBY_INTENT_DIR);
      if (owned?.deny) decide("deny", "The gate's coordination files are off-limits.");
      request = owned;
    } catch {
      // keep `request`
    }
  }
  if (!request) process.exit(0);

  // The sandbox RunnerCore watches — pinned via env, not the command's cwd.
  const cwd = process.env.ZIBBY_INTENT_DIR || input.cwd || process.cwd();

  const deadlineS = Number(process.argv[2]);
  const deadlineMs =
    (Number.isFinite(deadlineS) && deadlineS > 0 ? deadlineS : DEFAULT_DEADLINE_S) * 1000;
  const startedAt = Date.now();

  // One request in flight per run: parallel tool calls (several MCP reads, parallel
  // `Task`s) would otherwise overwrite each other's request file and strand a hook.
  if (!acquireGateLock(cwd, deadlineMs)) {
    decide("deny", "Approval window elapsed with no decision — denied fail-safe.");
  }

  // Under the lock (a queued hook must not delete the holder's decision): drop any stale or
  // pre-planted decision, then announce the request with a fresh nonce the decision must echo.
  rmSync(path.join(cwd, DECISION_FILE), { force: true });
  const nonce = randomUUID();
  writeFileSync(path.join(cwd, REQUEST_FILE), JSON.stringify({ ...request, nonce }), "utf8");

  const decision = waitForDecision(
    path.join(cwd, DECISION_FILE),
    Math.max(0, deadlineMs - (Date.now() - startedAt)),
    nonce,
  );
  // an allowed MCP call is handed back to Claude's own permission layer (auto
  // mode / allow-list) instead of overriding it — the gate only ever adds a check.
  if (decision === "allow" && isMcpCall(input)) process.exit(0);
  if (decision === "allow") decide("allow", "Approved by the gate.");
  if (decision === "timeout") {
    rmSync(path.join(cwd, REQUEST_FILE), { force: true });
    decide("deny", "Approval window elapsed with no decision — denied fail-safe.");
  }
  decide("deny", "Blocked by the gate (denied).");
}

// Run only as a CLI entry point; an `import` (the classifier unit tests) does not
// trigger the blocking gate flow.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
