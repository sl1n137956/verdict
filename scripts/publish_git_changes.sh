#!/usr/bin/env bash
# Publish paths to origin/<branch> from the GitHub Actions jobs.
# The bot identity is set before pull --rebase. Rebase writes a commit, and
# that commit fails with an empty committer name when identity is only on
# the original git commit command.
# A remote that moved is retried up to 3 times (pull --rebase, then push).
# A content conflict aborts and fails. This script never force-pushes.

set -euo pipefail

usage() {
  echo "usage: publish_git_changes.sh [--repo DIR] <branch> <commit-message> <unchanged-message> <path> [path...]" >&2
  exit 2
}

repo="."
if [[ "${1:-}" == "--repo" ]]; then
  [[ $# -ge 6 ]] || usage
  repo="$2"
  shift 2
fi
[[ $# -ge 4 ]] || usage

branch="$1"
message="$2"
unchanged="$3"
shift 3

cd "$repo"

# Before any commit or pull --rebase. A replayed commit uses this identity.
git config --local user.name 'github-actions[bot]'
git config --local user.email '41898282+github-actions[bot]@users.noreply.github.com'

git add -- "$@"
if git diff --cached --quiet; then
  echo "$unchanged"
  exit 0
fi

git commit -m "$message"

# A branch that does not exist yet cannot be rebased onto. The first push
# creates it. Exit 2 from ls-remote means the remote has no such head.
ls_status=0
set +e
git ls-remote --exit-code --heads origin "$branch" >/dev/null 2>&1
ls_status=$?
set -e
if [[ "$ls_status" -eq 2 ]]; then
  git push origin "HEAD:${branch}"
  echo "Published to ${branch}."
  exit 0
fi

for attempt in 1 2 3; do
  if git pull --rebase origin "$branch" && git push origin "HEAD:${branch}"; then
    echo "Published to ${branch} on attempt ${attempt}."
    exit 0
  fi
  git rebase --abort 2>/dev/null || true
  echo "Attempt ${attempt} to rebase onto ${branch} and push failed." >&2
done

echo "Failed to publish to ${branch} without overwriting remote commits." >&2
exit 1
