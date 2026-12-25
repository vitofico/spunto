#!/usr/bin/env bash
# Every validation job and the publisher must assemble the identical planned tree.
set -euo pipefail
cd "$(dirname "$0")/.."
android_version=${1-}
expected_tree=${2-}
if [[ -n "$android_version" ]]; then
  release=$(python3 scripts/prepare-android-release.py --version "$android_version")
  code=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["versionCode"])' <<< "$release")
  notes=fastlane/metadata/android
  if [[ -e "$notes/en-US/changelogs/pending.txt" || -e "$notes/it-IT/changelogs/pending.txt" ]]; then
    for language in en-US it-IT; do
      directory="$notes/$language/changelogs"
      [[ -s "$directory/pending.txt" && ! -e "$directory/$code.txt" ]] || {
        echo "Expected both pending store notes and no prior entry for $code." >&2
        exit 1
      }
    done
    for language in en-US it-IT; do
      directory="$notes/$language/changelogs"
      git mv -- "$directory/pending.txt" "$directory/$code.txt"
    done
  fi
  git add -- android/gradle.properties distribution/fdroid/metadata/io.theficos.spunto.yml
fi
git diff --quiet || {
  echo 'Tracked source outside the prepared index has changed.' >&2
  exit 1
}
tree=$(git write-tree)
if [[ -n "$expected_tree" && "$tree" != "$expected_tree" ]]; then
  echo 'Prepared source differs from the tree selected for validation.' >&2
  exit 1
fi
printf '%s\n' "$tree"
