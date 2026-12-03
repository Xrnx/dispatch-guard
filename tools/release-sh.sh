#!/usr/bin/env bash
# Release the companion after J's upload, in one step: push sh-hooks, push a release branch, open a
# pull request to main, merge it, read main back and compare it with the released commit.
# Usage: tools/release-sh.sh "<pull request title>" ["<pull request body>"]   (run at the uploaded commit)
set -euo pipefail
cd "$(dirname "$0")/.."
title="${1:?usage: release-sh.sh \"<pull request title>\" [body]}"
repo="Xrnx/dispatch-guard"
ver="$(python3 -c 'import json;print(json.load(open("sh-plugin/plugin.json"))["version"])')"
head="$(git rev-parse HEAD)"; br="release-sh-$ver"
body="${2:-Companion $ver. Uploaded by J.}"
git fetch -q origin
git merge-base --is-ancestor origin/sh-hooks HEAD || { echo "RESULT: FAILED origin/sh-hooks has commits this clone lacks; rebase first" >&2; exit 1; }
git -c push.negotiate=true push -q origin HEAD:sh-hooks
git push -q origin "$head:refs/heads/$br"
n="$(gh api "repos/$repo/pulls" -f title="$title" -f head="$br" -f base=main -f body="$body" --jq .number)"
gh api -X PUT "repos/$repo/pulls/$n/merge" -f merge_method=merge --jq '"merged=\(.merged) \(.sha)"'
git fetch -q origin main
if git diff --quiet "$head" FETCH_HEAD; then echo "RESULT: OK main $(git rev-parse --short FETCH_HEAD) matches $br, pull request $n: https://github.com/$repo/pull/$n"
else echo "RESULT: FAILED main differs from $head" >&2; exit 1; fi
