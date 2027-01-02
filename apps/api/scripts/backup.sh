#!/usr/bin/env bash
#
# ZIBBY backup (Phase 8.3) — vault → git (local commit, NO push); data/ → rsync.
#
# Law 3: this NEVER pushes anywhere. The vault is committed to a LOCAL git repo; the
# runtime data dirs are rsynced to a LOCAL / mounted target with 7 rotating
# day-of-week subdirs. Offsite is the operator's explicit choice (add a private git
# remote and push it yourself, or point ZIBBY_BACKUP_DIR at a mounted volume).
#
# Idempotent and no-op safe: a clean vault commits nothing, a missing data dir is
# skipped, and it exits 0 on "nothing to back up".
#
# Env:
#   ZIBBY_DATA_DIR        data root (default: ~/Library/Application Support/ZibbyOS/data)
#   ZIBBY_BACKUP_DIR      rsync destination root (REQUIRED for the data rsync)
#   TEST_BACKUP_DATE      override the backup date (YYYY-MM-DD; tests only)
# The vault committed is `vaultPath` from <data>/machine/config.json (Settings → Runtime →
# Mozek); without it <data>/vault when ZIBBY_DATA_DIR is set, else ~/Documents/AI/Vault.
# Flags:
#   --include-credentials  also rsync the credentials dir (excluded by default)
set -euo pipefail

INCLUDE_CREDENTIALS=0
for arg in "$@"; do
  case "$arg" in
    --include-credentials) INCLUDE_CREDENTIALS=1 ;;
    *) echo "backup.sh: unknown arg: $arg" >&2; exit 2 ;;
  esac
done

# ---- 0. rsync preflight (BEFORE the vault git commit below) -----------------------
# `set -euo pipefail` means a missing `rsync` would otherwise abort with a raw exit
# 127 partway through step 2 — AFTER the vault commit already ran, leaving a half
# backup (vault committed, data/ never rsynced). Only relevant when a data rsync was
# actually requested (ZIBBY_BACKUP_DIR set); a vault-only run has no rsync dependency.
if [ -n "${ZIBBY_BACKUP_DIR:-}" ] && ! command -v rsync >/dev/null 2>&1; then
  echo "backup.sh: rsync not found — install it or unset ZIBBY_BACKUP_DIR" >&2
  exit 1
fi

# The same data root and vault the API uses (apps/api/src/shared/data-dir.ts).
DATA_DIR="${ZIBBY_DATA_DIR:-$HOME/Library/Application Support/ZibbyOS/data}"

# A missing or garbage config (or no node) prints nothing: the default below applies.
VAULT="$(node -e '
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { vaultPath } = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (typeof vaultPath !== "string" || !vaultPath.trim()) process.exit(0);
  const p = vaultPath.trim();
  const home = os.homedir();
  process.stdout.write(
    path.resolve(p === "~" ? home : p.startsWith("~/") ? path.join(home, p.slice(2)) : p),
  );
' "$DATA_DIR/machine/config.json" 2>/dev/null || true)"
if [ -z "$VAULT" ]; then
  if [ -n "${ZIBBY_DATA_DIR:-}" ]; then VAULT="$DATA_DIR/vault"; else VAULT="$HOME/Documents/AI/Vault"; fi
fi
DAY_OF_WEEK="$(date +%u)" # 1..7 (Mon..Sun)

log() { echo "[backup $(date '+%H:%M:%S')] $*"; }

# ---- 1. Vault → git (local commit, no remote, no push) ----------------------------
if [ -d "$VAULT" ]; then
  if [ ! -d "$VAULT/.git" ]; then
    log "initializing git repo in vault: $VAULT"
    git -C "$VAULT" init -q
  fi
  git -C "$VAULT" add -A
  if git -C "$VAULT" diff --cached --quiet; then
    log "vault: nothing to commit"
  else
    # Supply a committer identity inline so the backup commit works on any host,
    # even one with no global git identity (a CI runner, or a fresh self-hosted
    # ZIBBY box). Inline `-c` never mutates the repo/global config.
    git -C "$VAULT" \
      -c user.name="ZIBBY Backup" \
      -c user.email="zibby@localhost" \
      commit -q -m "vault backup ${TEST_BACKUP_DATE:-$(date +%F)}"
    log "vault: committed"
  fi
else
  log "vault dir not found, skipping vault backup: $VAULT"
fi

# ---- 2. data/ → rsync (rotating day-of-week subdir) -------------------------------
if [ -n "${ZIBBY_BACKUP_DIR:-}" ]; then
  DEST="$ZIBBY_BACKUP_DIR/$DAY_OF_WEEK"
  mkdir -p "$DEST"
  # Runtime dirs worth backing up. credentials is OPT-IN (secrets).
  DIRS=(runs approvals tasks channels activity budget-ledger integrations projects vault automations agents skills)
  if [ "$INCLUDE_CREDENTIALS" -eq 1 ]; then DIRS+=(credentials); fi
  for d in "${DIRS[@]}"; do
    src="$DATA_DIR/$d"
    [ -e "$src" ] || continue
    rsync -a --delete "$src" "$DEST/"
    log "rsynced $d → $DEST/"
  done
  # The committed global config files travel too.
  # Plus what is switched on on this machine (not in the recipes repo).
  for f in budget.json mandate.json POLICY.md automations-state.json mcp-enabled.json \
    companies-state.json .machine-settings.done; do
    [ -e "$DATA_DIR/$f" ] && rsync -a "$DATA_DIR/$f" "$DEST/"
  done
  log "data backup complete → $DEST"
else
  log "ZIBBY_BACKUP_DIR unset — skipping data rsync (vault commit still ran)"
fi

log "done"
exit 0
