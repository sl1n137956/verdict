#!/usr/bin/env bash
# Race the publisher the way the feature job fails in CI.
# A feature clone writes its output. Another clone pushes to the same remote
# before the save step. The save step is scripts/publish_git_changes.sh, the
# script the workflows call. Identity comes only from that script: HOME is an
# empty directory and system git config is ignored.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="${REPO_ROOT}/scripts/publish_git_changes.sh"
BOT_NAME='github-actions[bot]'
BOT_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'

EMPTY_HOME="$(mktemp -d)"
WORK="$(mktemp -d)"
trap 'rm -rf "$EMPTY_HOME" "$WORK"' EXIT

export HOME="$EMPTY_HOME"
export GIT_CONFIG_NOSYSTEM=1
unset GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0 || true
unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL EMAIL || true

echo "HOME=${HOME}"
echo "GIT_CONFIG_NOSYSTEM=${GIT_CONFIG_NOSYSTEM}"
if [[ -e "${HOME}/.gitconfig" ]]; then
  echo "HOME is not an empty git config directory" >&2
  exit 1
fi
if git config --global --get user.name >/dev/null 2>&1; then
  echo "global user.name is set" >&2
  exit 1
fi
echo "no global user.name"

config_line="$(grep -n "git config --local user.name" "$SCRIPT" | head -1 | cut -d: -f1)"
pull_line="$(grep -n "git pull --rebase" "$SCRIPT" | head -1 | cut -d: -f1)"
if [[ -z "$config_line" || -z "$pull_line" || "$config_line" -ge "$pull_line" ]]; then
  echo "bot identity is not set before pull --rebase" >&2
  exit 1
fi
echo "bot identity is configured on line ${config_line}, before pull --rebase on line ${pull_line}"

if grep -nE -- '--force' "$SCRIPT" "${REPO_ROOT}/.github/workflows/"*.yml; then
  echo "force push is present" >&2
  exit 1
fi
echo "no force-push flags in the publisher or workflows"

blob_to() {
  local git_dir="$1"
  local spec="$2"
  local dest="$3"
  git --git-dir="$git_dir" cat-file blob "$spec" >"$dest"
}

assert_bot_head() {
  local git_dir="$1"
  local rev="$2"
  local name email author author_email
  name="$(git --git-dir="$git_dir" log -1 --format='%cn' "$rev")"
  email="$(git --git-dir="$git_dir" log -1 --format='%ce' "$rev")"
  author="$(git --git-dir="$git_dir" log -1 --format='%an' "$rev")"
  author_email="$(git --git-dir="$git_dir" log -1 --format='%ae' "$rev")"
  if [[ "$name" != "$BOT_NAME" || "$email" != "$BOT_EMAIL" || "$author" != "$BOT_NAME" || "$author_email" != "$BOT_EMAIL" ]]; then
    echo "expected ${BOT_NAME} <${BOT_EMAIL}> as author and committer, got author ${author} <${author_email}> committer ${name} <${email}>" >&2
    exit 1
  fi
  echo "head ${rev} author and committer are ${BOT_NAME} <${BOT_EMAIL}>"
}

# Unrelated race on main: the feature build's files and the other job's file
# do not overlap. Save must rebase onto the other commit and keep both.
unrelated_dir="${WORK}/unrelated"
mkdir -p "$unrelated_dir"
remote="${unrelated_dir}/remote.git"
git init -b main --bare "$remote" >/dev/null
git init -b main "${unrelated_dir}/seed" >/dev/null
git -C "${unrelated_dir}/seed" config user.name 'Setup'
git -C "${unrelated_dir}/seed" config user.email 'setup@example.com'
mkdir -p "${unrelated_dir}/seed/data/nba"
printf '%s\n' 'seed-games' >"${unrelated_dir}/seed/data/nba/games.csv"
printf '%s\n' 'seed' >"${unrelated_dir}/seed/README.md"
git -C "${unrelated_dir}/seed" add README.md data/nba/games.csv
git -C "${unrelated_dir}/seed" commit -m 'Seed main' >/dev/null
git -C "${unrelated_dir}/seed" remote add origin "$remote"
git -C "${unrelated_dir}/seed" push -u origin main >/dev/null
start_head="$(git --git-dir="$remote" rev-parse refs/heads/main)"

git clone "$remote" "${unrelated_dir}/feature" >/dev/null
git clone "$remote" "${unrelated_dir}/other" >/dev/null
git -C "${unrelated_dir}/other" config user.name 'Other Job'
git -C "${unrelated_dir}/other" config user.email 'other@example.com'
if git -C "${unrelated_dir}/feature" config --local --get user.name >/dev/null 2>&1; then
  echo "feature clone already has a local user.name" >&2
  exit 1
fi

clean_out="$(
  cd "${unrelated_dir}/feature"
  bash "$SCRIPT" main "Rebuild NBA pregame features" "NBA features unchanged." data/nba
)"
clean_head="$(git --git-dir="$remote" rev-parse refs/heads/main)"
if [[ "$clean_out" != "NBA features unchanged." || "$clean_head" != "$start_head" ]]; then
  echo "clean tree published: output=${clean_out} head=${clean_head}" >&2
  exit 1
fi
git -C "${unrelated_dir}/feature" config --local --unset user.name
git -C "${unrelated_dir}/feature" config --local --unset user.email
echo "clean tree: remote stayed ${clean_head}"

# The feature build starts here, at start_head. It writes output. The other
# job then lands an unrelated commit. Save runs only after that push.
printf '%s\n' 'feature-games' >"${unrelated_dir}/feature/data/nba/games.csv"
printf '%s\n' 'feature-table' >"${unrelated_dir}/feature/data/nba/team_features.csv"
mkdir -p "${unrelated_dir}/expected/data/nba"
cp "${unrelated_dir}/feature/data/nba/games.csv" "${unrelated_dir}/expected/data/nba/games.csv"
cp "${unrelated_dir}/feature/data/nba/team_features.csv" "${unrelated_dir}/expected/data/nba/team_features.csv"

printf '%s\n' 'other-job-notes' >"${unrelated_dir}/other/notes.txt"
git -C "${unrelated_dir}/other" add notes.txt
git -C "${unrelated_dir}/other" commit -m 'Other job commit' >/dev/null
git -C "${unrelated_dir}/other" push origin HEAD:main >/dev/null
other_sha="$(git --git-dir="$remote" rev-parse refs/heads/main)"
old_head="$other_sha"
echo "unrelated race: feature build started at ${start_head}"
echo "unrelated race: other job pushed ${other_sha} before save"

(
  cd "${unrelated_dir}/feature"
  bash "$SCRIPT" main "Rebuild NBA pregame features" "NBA features unchanged." data/nba
)
new_head="$(git --git-dir="$remote" rev-parse refs/heads/main)"
echo "unrelated race: save succeeded at ${new_head}"

git --git-dir="$remote" merge-base --is-ancestor "$other_sha" "$new_head"
echo "unrelated race: other commit ${other_sha} is an ancestor of ${new_head}"
git --git-dir="$remote" merge-base --is-ancestor "$old_head" "$new_head"
echo "unrelated race: old head ${old_head} is an ancestor of ${new_head}"
git --git-dir="$remote" merge-base --is-ancestor "$start_head" "$new_head"
parent="$(git --git-dir="$remote" rev-parse "${new_head}^")"
if [[ "$parent" != "$other_sha" ]]; then
  echo "unrelated race: new head parent ${parent} is not the other job commit" >&2
  exit 1
fi
echo "unrelated race: new head parent is the other job commit"

blob_to "$remote" "${new_head}:notes.txt" "${unrelated_dir}/actual-notes.txt"
cmp "${unrelated_dir}/other/notes.txt" "${unrelated_dir}/actual-notes.txt"
blob_to "$remote" "${other_sha}:notes.txt" "${unrelated_dir}/other-notes-at-commit.txt"
cmp "${unrelated_dir}/actual-notes.txt" "${unrelated_dir}/other-notes-at-commit.txt"
echo "unrelated race: notes.txt matches the other job and is unchanged on that commit"

blob_to "$remote" "${new_head}:data/nba/games.csv" "${unrelated_dir}/actual-games.csv"
cmp "${unrelated_dir}/expected/data/nba/games.csv" "${unrelated_dir}/actual-games.csv"
echo "unrelated race: data/nba/games.csv byte-matches the feature build"
blob_to "$remote" "${new_head}:data/nba/team_features.csv" "${unrelated_dir}/actual-features.csv"
cmp "${unrelated_dir}/expected/data/nba/team_features.csv" "${unrelated_dir}/actual-features.csv"
echo "unrelated race: data/nba/team_features.csv byte-matches the feature build"
assert_bot_head "$remote" "$new_head"

# Same file on both sides. The retry must fail and leave the other job's bytes.
conflict_dir="${WORK}/conflict"
mkdir -p "$conflict_dir"
remote="${conflict_dir}/remote.git"
git init -b main --bare "$remote" >/dev/null
git init -b main "${conflict_dir}/seed" >/dev/null
git -C "${conflict_dir}/seed" config user.name 'Setup'
git -C "${conflict_dir}/seed" config user.email 'setup@example.com'
mkdir -p "${conflict_dir}/seed/data/nba"
printf '%s\n' 'seed-games' >"${conflict_dir}/seed/data/nba/games.csv"
git -C "${conflict_dir}/seed" add data/nba/games.csv
git -C "${conflict_dir}/seed" commit -m 'Seed games' >/dev/null
git -C "${conflict_dir}/seed" remote add origin "$remote"
git -C "${conflict_dir}/seed" push -u origin main >/dev/null

git clone "$remote" "${conflict_dir}/feature" >/dev/null
git clone "$remote" "${conflict_dir}/other" >/dev/null
git -C "${conflict_dir}/other" config user.name 'Other Job'
git -C "${conflict_dir}/other" config user.email 'other@example.com'

printf '%s\n' 'feature-build-line' >"${conflict_dir}/feature/data/nba/games.csv"
cp "${conflict_dir}/feature/data/nba/games.csv" "${conflict_dir}/expected-feature.csv"
printf '%s\n' 'other-job-line' >"${conflict_dir}/other/data/nba/games.csv"
git -C "${conflict_dir}/other" add data/nba/games.csv
git -C "${conflict_dir}/other" commit -m 'Other job edits the feature file' >/dev/null
git -C "${conflict_dir}/other" push origin HEAD:main >/dev/null
other_sha="$(git --git-dir="$remote" rev-parse refs/heads/main)"
old_head="$other_sha"
echo "same-file race: other job pushed ${other_sha} before save"

set +e
(
  cd "${conflict_dir}/feature"
  bash "$SCRIPT" main "Rebuild NBA pregame features" "NBA features unchanged." data/nba
) >"${conflict_dir}/out.txt" 2>"${conflict_dir}/err.txt"
status=$?
set -e
echo "same-file race: save exit ${status}"
if [[ "$status" -eq 0 ]]; then
  echo "same-file race: save succeeded and may have overwritten the other job" >&2
  exit 1
fi
grep -E 'Attempt [123] to rebase onto main and push failed|Failed to publish to main without overwriting remote commits' "${conflict_dir}/err.txt"
if ! grep -q 'Failed to publish to main without overwriting remote commits.' "${conflict_dir}/err.txt"; then
  echo "same-file race: save did not fail loudly" >&2
  exit 1
fi
echo "same-file race: save failed loudly"

new_head="$(git --git-dir="$remote" rev-parse refs/heads/main)"
if [[ "$new_head" != "$old_head" ]]; then
  echo "same-file race: remote head moved from ${old_head} to ${new_head}" >&2
  exit 1
fi
git --git-dir="$remote" merge-base --is-ancestor "$old_head" "$new_head"
echo "same-file race: remote head stayed ${new_head}"
blob_to "$remote" "${new_head}:data/nba/games.csv" "${conflict_dir}/actual-games.csv"
cmp "${conflict_dir}/other/data/nba/games.csv" "${conflict_dir}/actual-games.csv"
if cmp -s "${conflict_dir}/expected-feature.csv" "${conflict_dir}/actual-games.csv"; then
  echo "same-file race: feature bytes overwrote the other job" >&2
  exit 1
fi
cmp "${conflict_dir}/feature/data/nba/games.csv" "${conflict_dir}/expected-feature.csv"
echo "same-file race: data/nba/games.csv still has the other job's bytes"

# Detached odds-history worktree, the way the forecast and odds jobs publish.
detached_dir="${WORK}/detached"
mkdir -p "$detached_dir"
remote="${detached_dir}/remote.git"
git init -b main --bare "$remote" >/dev/null
git init -b main "${detached_dir}/seed" >/dev/null
git -C "${detached_dir}/seed" config user.name 'Setup'
git -C "${detached_dir}/seed" config user.email 'setup@example.com'
mkdir -p "${detached_dir}/seed/odds/nba/forecasts"
printf '%s\n' 'seed-forecast' >"${detached_dir}/seed/odds/nba/forecasts/seed.txt"
git -C "${detached_dir}/seed" add odds
git -C "${detached_dir}/seed" commit -m 'Seed odds' >/dev/null
git -C "${detached_dir}/seed" branch odds-history
git -C "${detached_dir}/seed" remote add origin "$remote"
git -C "${detached_dir}/seed" push origin main >/dev/null
git -C "${detached_dir}/seed" push origin odds-history >/dev/null

git clone "$remote" "${detached_dir}/collector" >/dev/null
git clone -b odds-history "$remote" "${detached_dir}/other" >/dev/null
git -C "${detached_dir}/other" config user.name 'Other Job'
git -C "${detached_dir}/other" config user.email 'other@example.com'
printf '%s\n' 'other-odds-note' >"${detached_dir}/other/unrelated.txt"
git -C "${detached_dir}/other" add unrelated.txt
git -C "${detached_dir}/other" commit -m 'Other odds commit' >/dev/null
git -C "${detached_dir}/other" push origin HEAD:odds-history >/dev/null
other_sha="$(git --git-dir="$remote" rev-parse refs/heads/odds-history)"

git -C "${detached_dir}/collector" fetch origin odds-history >/dev/null
stage="${detached_dir}/stage"
git -C "${detached_dir}/collector" worktree add --detach "$stage" origin/odds-history >/dev/null
# The fetch above updated origin/odds-history to the other job. Reset the
# worktree to the parent, which is where a build that started earlier sits.
git -C "$stage" checkout --detach "${other_sha}^" >/dev/null
mkdir -p "${stage}/odds/nba/forecasts"
printf '%s\n' 'feature-forecast' >"${stage}/odds/nba/forecasts/today.txt"
cp "${stage}/odds/nba/forecasts/today.txt" "${detached_dir}/expected-forecast.txt"
echo "detached race: other job pushed ${other_sha} before save"
bash "$SCRIPT" --repo "$stage" odds-history "Record NBA seed Elo forecasts" "Forecasts unchanged." odds/nba/forecasts
new_head="$(git --git-dir="$remote" rev-parse refs/heads/odds-history)"
git --git-dir="$remote" merge-base --is-ancestor "$other_sha" "$new_head"
parent="$(git --git-dir="$remote" rev-parse "${new_head}^")"
if [[ "$parent" != "$other_sha" ]]; then
  echo "detached race: parent ${parent} is not ${other_sha}" >&2
  exit 1
fi
blob_to "$remote" "${new_head}:odds/nba/forecasts/today.txt" "${detached_dir}/actual-forecast.txt"
cmp "${detached_dir}/expected-forecast.txt" "${detached_dir}/actual-forecast.txt"
blob_to "$remote" "${new_head}:unrelated.txt" "${detached_dir}/actual-unrelated.txt"
cmp "${detached_dir}/other/unrelated.txt" "${detached_dir}/actual-unrelated.txt"
assert_bot_head "$remote" "$new_head"
echo "detached race: save succeeded at ${new_head} and kept ${other_sha}"

# First push of a missing branch must not pull --rebase, and must not force.
orphan_dir="${WORK}/orphan"
mkdir -p "$orphan_dir"
remote="${orphan_dir}/remote.git"
git init -b main --bare "$remote" >/dev/null
git init -b main "${orphan_dir}/seed" >/dev/null
git -C "${orphan_dir}/seed" config user.name 'Setup'
git -C "${orphan_dir}/seed" config user.email 'setup@example.com'
printf '%s\n' 'main-body' >"${orphan_dir}/seed/README.md"
git -C "${orphan_dir}/seed" add README.md
git -C "${orphan_dir}/seed" commit -m 'Seed main' >/dev/null
git -C "${orphan_dir}/seed" remote add origin "$remote"
git -C "${orphan_dir}/seed" push -u origin main >/dev/null
main_sha="$(git --git-dir="$remote" rev-parse refs/heads/main)"
git clone "$remote" "${orphan_dir}/collector" >/dev/null
stage="${orphan_dir}/stage"
git -C "${orphan_dir}/collector" worktree add --detach "$stage" HEAD >/dev/null
git -C "$stage" checkout --orphan odds-history >/dev/null
git -C "$stage" rm -rf --quiet .
printf '%s\n' 'first-snapshot' >"${stage}/odds.txt"
bash "$SCRIPT" --repo "$stage" odds-history "Record NBA odds snapshot and live Elo forecasts" "Odds history unchanged." odds.txt
if git --git-dir="$remote" rev-parse --verify refs/heads/main >/dev/null; then
  if [[ "$(git --git-dir="$remote" rev-parse refs/heads/main)" != "$main_sha" ]]; then
    echo "new branch publish moved main" >&2
    exit 1
  fi
fi
new_head="$(git --git-dir="$remote" rev-parse refs/heads/odds-history)"
blob_to "$remote" "${new_head}:odds.txt" "${orphan_dir}/actual-odds.txt"
printf '%s\n' 'first-snapshot' >"${orphan_dir}/expected-odds.txt"
cmp "${orphan_dir}/expected-odds.txt" "${orphan_dir}/actual-odds.txt"
assert_bot_head "$remote" "$new_head"
echo "new branch: published odds-history ${new_head} without moving main ${main_sha}"

echo "publish race test passed"
