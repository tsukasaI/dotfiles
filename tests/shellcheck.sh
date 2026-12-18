#!/usr/bin/env bash
# One target list for CI and pre-push, not a command inlined in each: the two
# must not drift on which files are covered.
set -euo pipefail
cd "$(dirname "$0")/.."

# Every tracked *.sh, so a new script can't be silently left out of the list,
# plus extensionless scripts, which the glob misses.
{ git ls-files -z '*.sh'; printf '%s\0' pi/pi-factory pi/pi-container git/agent-guard; } | xargs -0 shellcheck -x --severity=warning
