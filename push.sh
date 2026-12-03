#!/usr/bin/env bash
# Prepare → verify → commit → push in one step.
#
#   bash push.sh "commit message"
#
# The repo's .githooks/ do the preparing: the pre-commit hook rebuilds the
# tracked frontend/dist bundle (tsc + vite) and runs the Django system check
# whenever staged code touches it; the pre-push hook re-verifies the bundle is
# fresh before anything leaves the machine.
#
# Usage:
#   bash push.sh "message"   commit every working-tree change with that message
#   bash push.sh             push only — no commit (a dirty tree stays dirty)
set -euo pipefail
cd "$(dirname "$0")"

if [ $# -gt 0 ]; then
  git add -A
  if git diff --cached --quiet; then
    echo "Nothing to commit — the message was given but the tree is clean."
  else
    git commit -m "$*"
  fi
elif ! git diff --quiet || ! git diff --cached --quiet || [ -n "$(git ls-files -o --exclude-standard)" ]; then
  echo "Uncommitted changes — pass a message to commit them: bash push.sh \"message\""
  exit 1
fi

git push
