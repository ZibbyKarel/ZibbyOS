# Marketplaces (Claude Code plugin marketplaces)

The **marketplaces** module connects Claude Code plugin marketplaces to ZIBBY and
installs their plugins at **user scope** through the `claude plugin` CLI, so an
installed plugin is available in the operator's terminal `claude` sessions and in every
ZIBBY run. Design: `docs/plans/2026-10-26-marketplaces.md`.

## Pieces

| Piece      | File                                                       | Role                                                                                                                                                                     |
| ---------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contract   | `libs/contracts/src/marketplaces/marketplace.schema.ts`    | `MarketplaceSchema`, `MarketplaceSummarySchema`, `MarketplaceDetailSchema`, `MarketplacePluginSchema`, `AddMarketplaceInputSchema`, `MarketplaceSkillSchema`             |
| Contract   | `libs/contracts/src/marketplaces/marketplaces.contract.ts` | `marketplacesContract` under `/api/marketplaces` + `/api/marketplace-skills`                                                                                             |
| Store      | `apps/api/src/marketplaces/marketplaces.store.ts`          | ZIBBY's record `<data>/marketplaces.json`, re-read per call                                                                                                              |
| Catalog    | `apps/api/src/marketplaces/marketplace-catalog.ts`         | reads `marketplace.json` + plugin components and `installed_plugins.json` (`$TEST_CLAUDE_PLUGINS_DIR`)                                                                   |
| CLI        | `apps/api/src/marketplaces/marketplace-cli.ts`             | `MarketplaceCli` — the only `claude plugin` / `git` seam (env via `agentBaseEnv`); tests use a fake                                                                      |
| Service    | `apps/api/src/marketplaces/marketplaces.service.ts`        | add / update / install / uninstall / remove, dev links                                                                                                                   |
| Controller | `apps/api/src/marketplaces/marketplaces.controller.ts`     | 404 unknown marketplace/plugin, 400 bad source, 409 duplicate id / already-installed plugin / system marketplace, 422 refused path (guard), 502 CLI failure (its stderr) |

## Rules

- **Operator token:** every mutation (connect, remove, update, install-all, install, uninstall)
  needs `x-zibby-operator-token` (`OperatorTokenGuard`, `401 { message }` otherwise), because a
  plugin install runs its code in every run. `GET`s stay open. The Skills page's "sync all" runs
  each marketplace update through the same guarded route. See
  [approvals.md](./approvals.md#operator-token).
- Only marketplaces in ZIBBY's record are managed; others in Claude are untouched.
  Adding one Claude already knows from the same source/path **adopts** it.
- `-y` / `--accept-command` is never passed: a marketplace-declared command fails the
  install and the CLI's message is shown.
- **Dev mode** links each installed plugin's cache `installPath` to its dir in a git
  checkout (a local path as-is, or a git URL cloned into `$TEST_MARKETPLACES_CLONE_DIR`,
  default `~/.zibby/marketplaces`). Removals are guarded: a link is only replaced inside
  `<TEST_CLAUDE_PLUGINS_DIR>/cache/`, a link is swapped for an empty dir before
  `claude plugin uninstall`, only a managed clone is pulled or deleted (inside the clone
  root). The operator's own checkout is never modified or deleted. Plugin dirs must
  stay inside the marketplace after `realpath` (a symlink in a cloned repo cannot
  escape), and marketplace/plugin names must match `^[a-z0-9][a-z0-9._-]*$` (others
  are dropped) since they go into `claude plugin` argv. `marketplace update` runs with
  the links dropped and relinks afterwards; a failed uninstall restores its link.
- A connect is all-or-nothing: every guard (incl. dev links) runs before the record is
  written, and on failure ZIBBY undoes its own `claude plugin marketplace add` (never
  an adopted one) and a clone it made. `remove` checks the clone guard before any
  mutation and skips the CLI for a marketplace already removed in the terminal.
- Installing an already-installed plugin makes no CLI call (dev: relink; normal: 409).
  The list stays up (counts read 0) when the CLI is unavailable.
- `MarketplacesService.skillInstructions(name)` returns the `SKILL.md` body of an
  installed managed-marketplace skill by its bare name (null when absent) — how the
  `slack-digest` automation reads `zibby:slack-daily-digest`.
- Runs: `ClaudeRunCommandService` appends `--plugin-dir` for every installed plugin of
  every managed marketplace plus their plugin.json `dependencies` (transitively, any
  marketplace — under `--setting-sources ""` an unloaded dependency makes the CLI drop
  the plugin as `dependency-unsatisfied`), except plugins disabled in `settings.json`
  (`enabledPlugins`, the sibling of `$TEST_CLAUDE_PLUGINS_DIR`), missing installPaths and
  plugins with hooks other than `SessionStart` (see `docs/api/runner.md`). Also dropped:
  plugins that declare `hooks` in any skill/agent/command frontmatter, and plugins that
  ship their own MCP servers (`.mcp.json` or plugin.json `mcpServers`), since either
  starts a process in the run outside the approval gate. The run
  log prints the init event's `plugin_errors` as `⚠ plugin …` lines.

## System marketplace of the recipes repository

When the recipes root is a git checkout with `.claude-plugin/marketplace.json`, its
marketplace (`zibby-skills`) is a locked system entry: `system: { kind: "recipes", error? }`
on list and detail, no remove and no uninstall (409; the web hides both and links to
Settings → Runtime). Connecting another source of the same name is refused with 409 and
Claude's entry is pointed back.

`RecipesDevLinkService` calls `MarketplacesService.ensureRecipesLink()` after boot
(non-blocking) and after a recipes sync that changed the version in `plugin.json`:

1. upsert the dev-mode record (`source` = `localPath` = the checkout);
2. if Claude does not list the name with that directory, `claude plugin marketplace add
<checkout> --scope user`, which re-points an existing name (GitHub, another folder) and
   keeps installed plugins; it is verified and reported if the source did not change.
   Nothing is ever removed;
3. install the missing plugins and dev-link them to the checkout.

When all is right it only reads. It never runs with `ZIBBY_DATA_DIR`/`VITEST`, on a
secondary instance or when the recipes root is not its own git checkout. A failure (no
`claude` binary) is logged and shown as `system.error`; boot is unaffected. There is no
retry until the next boot or version change.

Being a managed marketplace, its plugins (and their dependencies) load into ZIBBY runs, and
the web lists `zibby:<skill>` instead of the local duplicate. Claude Code's cache markers
(`.in_use`, `.orphaned_at`) written through the link are never committed by the recipes sync.
