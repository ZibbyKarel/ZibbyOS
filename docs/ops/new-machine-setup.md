# New machine setup

What a fresh Mac needs before ZibbyOS is fully useful. Everything except the app itself is
a one-time step.

## 1. Install the app

Install `ZibbyOS.app` (desktop release). Env vars, data directories and the engine binaries
(`CLAUDE_BIN`, `OPENCODE_BIN`) are described in [Environment](./environment.md); how the app
runs is in [Deployment](./deployment.md).

## 2. Sign in to the engines

```bash
claude            # log in once (Claude Code)
opencode auth login
```

## 3. GitHub ssh key

The recipes clone runs ssh with `BatchMode=yes` and `StrictHostKeyChecking=accept-new` (an
existing `GIT_SSH_COMMAND` wins), so the key must load without a passphrase prompt (macOS
keychain or a running `ssh-agent`). `ssh -T git@github.com` is just an access check:

```bash
ssh -T git@github.com
```

## 4. Recipes

Settings → Runtime → **Recipes repository** holds this machine's checkout path and git
remote (both optional; operator token to change, restart to apply a new path). It replaces
the LaunchAgent that set `ZIBBY_RECIPES_DIR` — remove that agent once the path is set.

On first primary boot with no recipes checkout, the API clones the configured remote
(default `git@github.com:ZibbyKarel/zibby-recipes.git`, or `ZIBBY_RECIPES_REPO`). With a
configured path it clones right there; otherwise into `~/Workspace/zibby-recipes`, linked
as `~/Documents/AI/ZibbyOS/recipes -> ../../../Workspace/zibby-recipes`. The link is created
only if that path does not exist (an existing file, link or directory is never replaced); if
it is a dangling symlink under home, the clone goes into the link's target instead. Boot
waits for the clone for at most 120 s, and a clone failure never stops boot. It never clones
into a directory that holds files.

From then on ZibbyOS keeps the checkout in sync both ways (boot, every 5 minutes, the
**Synchronizovat** button): checked local changes are committed and **pushed to `main`
without a PR**, so the ssh key needs write access. A problem is shown next to the button
and in the Settings panel. If the clone failed (no key yet, offline), fix the cause, press
**Synchronizovat** and restart ZibbyOS to load the recipes. Resolution and sync rules:
[API overview](../api/overview.md).

## 5. Vault (mozek)

The second brain defaults to `~/Documents/AI/Vault` (iCloud). To use another place, set
`vaultPath` in the machine config (`<data>/machine/config.json`, data root
`~/Library/Application Support/ZibbyOS/data`). There is no env var for it (`TEST_VAULT_DIR` exists for tests only).

## 6. Claude Code plugin (automatic)

No manual step. After boot (and after a sync that changes the plugin version) the primary
instance points Claude Code's marketplace `zibby-skills` at the recipes checkout and
installs the `zibby` plugin, so your own `claude` sessions see the recipes' skills live.
It needs the `claude` CLI on PATH; a failure shows on the system entry under Marketplaces.
Details: [marketplaces](../api/marketplaces.md#system-marketplace-of-the-recipes-repository).
