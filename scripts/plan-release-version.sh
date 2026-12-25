#!/usr/bin/env bash
# Read all namespaces that can reserve a daily release number, including
# immutable images left behind by a run that did not promote its Git tags.
set -euo pipefail
cd "$(dirname "$0")/.."
date=$1
gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/git/matching-refs/tags/" > "$RUNNER_TEMP/git-tags.json"
gh api --paginate --slurp "users/$GITHUB_REPOSITORY_OWNER/packages/container/spunto-server/versions?per_page=100" > "$RUNNER_TEMP/image-tags.json"
android=$(python3 scripts/android-version.py | python3 -c 'import json,sys; print(json.load(sys.stdin)["versionName"])')
python3 scripts/server-release.py pick --date "$date" --android-version "$android" \
  --git-refs "$RUNNER_TEMP/git-tags.json" --package-versions "$RUNNER_TEMP/image-tags.json"
