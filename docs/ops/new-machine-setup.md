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

On first primary boot with no recipes checkout, the API clones
`git@github.com:ZibbyKarel/zibby-recipes.git` into `~/Workspace/zibby-recipes` and links it
as `~/Documents/AI/ZibbyOS/recipes -> ../../../Workspace/zibby-recipes`. The link is created
only if that path does not exist (an existing file, link or directory is never replaced); if
it is a dangling symlink under home, the clone goes into the link's target instead. Boot
waits for the clone for at most 120 s, and a clone failure never stops boot. It never clones
into a non-empty directory. Override the repo with `ZIBBY_RECIPES_REPO`.

If the clone failed (no key yet, offline), fix the cause and press **Synchronizovat** on the
AI page, then restart ZibbyOS to load the recipes. Resolution rules:
[API overview](../api/overview.md).

## 5. Vault (mozek)

The second brain defaults to `~/Documents/AI/Vault` (iCloud). To use another place, set
`vaultPath` in the machine config (`<data>/machine/config.json`, data root
`~/Library/Application Support/ZibbyOS/data`). There is no env var for it (`TEST_VAULT_DIR` exists for tests only).

## 6. Optional: Claude Code plugin

Gives your own `claude` sessions the recipes' skills:

```bash
claude plugin marketplace add ZibbyKarel/zibby-recipes
claude plugin install zibby@zibby-skills --scope user
```
