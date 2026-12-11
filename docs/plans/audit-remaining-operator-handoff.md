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

The OS-level boundary now exists in the repository, switched off: with `ZIBBY_AGENT_SANDBOX=1` agent
processes start under `sandbox-exec` with a profile that denies `~/.config/zibby` (and the directories of the
token-file overrides) to the agent and everything it starts (`apps/api/src/shared/agent-sandbox.ts`; runs,
remote chat turns, one-shot helpers; not your own interactive chat session). Checked for real: under the
profile reading the operator token fails with the kernel's refusal, by absolute path, after `cd`, through a
glob, from a grandchild process and for writes. A real `claude -p` turn ran a Bash tool call under it (and
could not read the token); headless Chromium and system Chrome start under it.

What is yours:

1. Turn it on: `launchctl setenv ZIBBY_AGENT_SANDBOX 1` and restart ZibbyOS (the app passes its environment
   to the API), or put it in `apps/api/.env` for the dev server.
2. Run one workflow that uses a signed-in publishing browser and one Slack-driven turn; those two were not
   exercised. If something fails, `launchctl unsetenv ZIBBY_AGENT_SANDBOX`.
3. Once it holds, say so and ZIBBY makes it the default. It stays off until then: switching it on for
   every run is a behaviour change you have not asked for.
4. Not covered: one-shot helpers on the opencode engine, the MCP health probe's child, and anything you run
   yourself in an interactive session.

Until it is on: treat the operator token as readable by any agent that runs on this machine.

## 3. Security lead 22: the update-signing key in the release workflow (P2)

`.github/workflows/desktop-release.yml` read the signing secrets as repository secrets with no gate. The
workflow side is done: the job runs in the environment `release`, and a manual run starts only from `main`.
GitHub creates the environment unprotected on the next run and the repository secrets keep working, so the
release is not broken; the protection itself is in GitHub's settings:

1. Settings → Environments → `release` (create it, or open it after the next run): add yourself as required
   reviewer; limit deployment branches and tags to `main` and `desktop-v*`.
2. Add `MAC_SIGNING_CERT_P12` and `MAC_SIGNING_CERT_PASSWORD` to that environment, then delete them from
   the repository secrets.
3. Check: start a release; the job must wait for your approval. `pnpm release:*` watches the run, so it will
   sit at that approval until you give it.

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
- **Other ways to widen a cap.** Changing a team's company, or deleting a company, changes projects'
  effective caps and needs no operator token.
- **Budgets scope.** The original Budgets design sheet was not on disk; the scope (release, release all,
  inline cap editing) was taken from the audit's list. "Raise daily limit", OpenAI-limit and threshold editing
  were left out: there is no global daily cap and no write path for the other two.
- **Budgets page** lists only projects that already have a cap, so a first cap is still set on the project
  detail. A hook without a name shows an empty name in the registry list.

## 5. Not verified

- Desktop remote mode with the enforced CSP (needs a second instance).
- Installing an update through the in-app dialog, and the signer check refusing a bad build (lead 26): only
  unit tests; the smoke never pressed "Update now".
- A health probe of a real third-party MCP server; the SSE probe path has no test.
- Whether Claude Code expands `/zibby:<id>` in `-p` mode, which the command usage count relies on.
- Lead 19 (a Finder alias is refused): the smoke only checked that a path outside the home directory is
  refused.
- `project-health.e2e` returned a 401 once when run together with other e2e files; alone it passes.
- Usage counters can lose an increment when two API processes (the app and a dev server) share a data dir.
- Three files in `~/Library/Application Support/ZibbyOS/data/mcp-credentials/` were rewritten at 12:21:51
  on 2026-12-11, at a moment when no smoke app was running; what did it is not known.
- Phone widths.

## 6. Small leftovers

- The update dialog's error text and the native follow-up boxes (runs question, install failure, "can't
  update itself from here") are English.
- Unused i18n keys `deleteTitle` / `deleteBody` of the five registries that now use undo.
- On first start the update dialog can open on top of the "Name this computer" dialog.
