# Audits: what is left for the operator (2026-12-11)

Everything else from `audits/security/run-1/REPORT.md` and `audits/design-audit-2026-12-10.md` is on `main`
(per-finding tables in `north-star-night-run-handoff.md`, rounds two to five). What follows could not be done
from inside the repository, or was left as a decision.

## 1. Before anything else

- `main` is local only (not pushed) and unreleased. The last release is desktop-v1.15.0. Review, then
  `git push` and `pnpm release:minor` (preflight needs `pnpm_config_store_dir=<an empty dir>`; the store in
  `~/Library/pnpm/store/v11` is corrupt).
- Commit `fb6b54f3e` from the first night was never reviewed by a person.
- A local, ad-hoc-signed build of today's `main` is in `apps/desktop/release/` (ZibbyOS-1.15.0). It was run
  once on throwaway data; it is not installed. Delete it or ignore it; do not install it over the signed app.

## 2. Security lead 3: agents can read the operator token (P1)

Today the operator and instance token files under `~/.config/zibby` are kept from agents only by a path
pattern in the approval hook (`apps/api/src/runner/claude-approval-hook.mjs`). An agent that reads the file
another way can approve its own actions. Since today the operator token also guards hook / MCP / marketplace
writes, raising a budget cap and releasing a held task, so this lead now protects more than it did.

It needs an OS-level boundary, which is a permission change on your machine (a Never-rule for ZIBBY):

1. Decide the boundary: a separate macOS user for agent processes, or a sandbox profile (`sandbox-exec`) around
   the agent CLI that denies reads of `~/.config/zibby`.
2. Separate user: create it, move nothing; make `~/.config/zibby` mode `700` owned by you (check with
   `ls -ld ~/.config/zibby`), and have the runner start agent CLIs as that user. The runner side
   (`apps/api/src/runner/`, one spawn point in `RunnerCore`) is a code change ZIBBY can make once the user
   exists and you say how it may switch to it (sudoers rule or a launchd helper).
3. Sandbox profile: ZIBBY can write the profile and wrap the spawn; you only need to approve that the agent CLIs
   run under it, because it changes what they may read.
4. Check: from an agent run, `cat ~/.config/zibby/<token file>` must fail at the OS, not at the hook.

Until then: treat the operator token as readable by any agent that runs on this machine.

## 3. Security lead 22: the update-signing key in the release workflow (P2)

`.github/workflows/desktop-release.yml` reads `MAC_SIGNING_CERT_P12` and `MAC_SIGNING_CERT_PASSWORD` as
repository secrets, so every step of the job, and any workflow someone can dispatch, can reach them.

1. GitHub → repository → Settings → Environments → new environment `release`; add yourself as required
   reviewer; limit deployment branches and tags to `main` and `desktop-v*`.
2. Add the two secrets to that environment, then delete them from the repository secrets.
3. Tell ZIBBY it is done. The YAML change is then two lines: `environment: release` on the signing job, and
   a guard so a manual dispatch only runs from `main`. It was not made today, because without the environment
   and its secrets the next release would fail.
4. Check: start a release; the job must wait for your approval before the signing step.

## 4. Decisions left open

- **Second MCP write path.** Signing in to a connected service writes an MCP server file with the instance
  token only (`connected-services.service.ts`, `writeMcpServer`). The command is fixed. Guarding it with the
  operator token would make the sign-in widget ask for the token.
- **Approving a held task while ZIBBY is paused.** The new release route refuses while paused; the older
  `POST /api/approvals/:id/approve` still releases the same task while paused.
- **Agent, workflow and connected-service deletes** use a plain danger dialog, not hold-to-confirm.
- **Unlinking a project from a company that has caps** now needs the operator token (it widens the effective
  cap); that panel shows the refusal as a toast only.
- **Root `CLAUDE.md`.** The rule "light deletes: undo; heavy deletes: hold-to-confirm" is in
  `docs/web/overview.md`. If you want it in the interaction grammar, add one line to `CLAUDE.md`.
- **Budgets page** lists only projects that already have a cap, so a first cap is still set on the project
  detail. A hook without a name shows an empty name in the registry list.

## 5. Not verified

- Desktop remote mode with the enforced CSP (needs a second instance).
- Installing an update through the in-app dialog, and the signer check refusing a bad build (lead 26): only
  unit tests; the smoke never pressed "Update now".
- A health probe of a real third-party MCP server; the SSE probe path has no test.
- Whether Claude Code expands `/zibby:<id>` in `-p` mode, which the command usage count relies on.
- Phone widths.

## 6. Small leftovers

- The update dialog's error text and the native follow-up boxes (runs question, install failure, "can't
  update itself from here") are English.
- Unused i18n keys `deleteTitle` / `deleteBody` of the five registries that now use undo.
- On first start the update dialog can open on top of the "Name this computer" dialog.
