#!/usr/bin/env bash
# Run a long/noisy command with its full output in a temp file; print only the tail.
# Usage: tools/run-logged.sh <command...>
# Then read more of the log only if the tail is not enough (grep/sed the printed path).
set -u
log="$(mktemp "${TMPDIR:-/tmp}/run-logged.XXXXXX")"
"$@" >"$log" 2>&1
code=$?
echo "--- exit $code | full log: $log ($(wc -l <"$log" | tr -d ' ') lines) | last 40: ---"
tail -n 40 "$log"
exit "$code"
