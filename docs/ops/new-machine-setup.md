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

The recipes clone uses ssh in batch mode, so the key must load without a passphrase prompt
(macOS keychain or a running `ssh-agent`). Run this once to accept GitHub's host key and
check access:

```bash
ssh -T git@github.com
```

## 4. Recipes

On first primary boot with no recipes checkout, the API clones
`git@github.com:ZibbyKarel/zibby-recipes.git` into `~/Workspace/zibby-recipes` and links it
as `~/Documents/AI/ZibbyOS/recipes -> ../../../Workspace/zibby-recipes`. The clone is
bounded to 120 s, never blocks boot, and never writes into a non-empty directory. Override
the repo with `ZIBBY_RECIPES_REPO`.

If the clone failed (no key yet, offline), fix the cause and press **Synchronizovat** on the
AI page, then restart ZibbyOS to load the recipes. Resolution rules:
[API overview](../api/overview.md).

## 5. Vault (mozek)

The second brain defaults to `~/Documents/AI/Vault` (iCloud). To use another place, set
`vaultPath` in the machine config (`<data>/machine/config.json`, data root
`~/Library/Application Support/ZibbyOS/data`) or the `VAULT_DIR` env var.

## 6. Optional: Claude Code plugin

Gives your own `claude` sessions the recipes' skills:

```bash
claude plugin marketplace add ZibbyKarel/zibby-recipes
claude plugin install zibby@zibby-skills --scope user
```
