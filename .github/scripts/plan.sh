#!/usr/bin/env bash
# Decides what a run has to do, from the files that changed. Prints key=value lines.
#   plan.sh <default branch> <true when this run may release>
set -euo pipefail

last=$(git describe --tags --abbrev=0 --match 'v[0-9]*' "origin/$1")
# The default branch is compared with the last release, so nothing is lost if a release fails.
if [ "$2" = true ]; then base=$last; else base=$(git merge-base "origin/$1" HEAD); fi
files=$(git diff --name-only "$base" HEAD)

touches() { if grep -qE "$1" <<<"$files"; then echo true; else echo false; fi; }
all=$(touches '^\.github/(workflows|scripts)/')
either() { if [ "$all" = true ] || [ "$1" = true ]; then echo true; else echo false; fi; }

deps='^package(-lock)?\.json$|^electron\.vite\.config'
packaging=$(touches "^build/|^electron-builder|^install\.ps1$|^test/install|$deps")
shipped=$(touches "^(src|resources|build)/|^electron-builder|$deps")
release=$([ "$2" = true ] && echo "$shipped" || echo false)

# package.json sets the version by hand when it is ahead of the last release. Otherwise commits
# do: "feat!:" or BREAKING CHANGE for a major, "feat:" for a minor, anything else for a patch.
version=$(node -p 'require("./package.json").version')
if [ "$(printf '%s\n' "${last#v}" "$version" | sort -V | tail -1)" = "${last#v}" ]; then
  IFS=. read -r major minor patch <<<"${last#v}"
  log=$(git log --format='%s%n%b' "$last..HEAD")
  if grep -qE '^[a-z]+(\([^)]*\))?!:|^BREAKING CHANGE' <<<"$log"; then version=$((major + 1)).0.0
  elif grep -qE '^feat(\([^)]*\))?:' <<<"$log"; then version=$major.$((minor + 1)).0
  else version=$major.$minor.$((patch + 1)); fi
fi

echo "test=$(either "$(touches "^(src|test)/|^tsconfig|^vitest|^eslint|$deps")")"
echo "ui=$(either "$(touches "^(src|resources)/|^test/(e2e|fake-host/)|$deps")")"
echo "server=$(either "$(touches "^src/(shared|main)/|^test/real|$deps")")"
echo "package=$(either "$([ "$release" = true ] || [ "$packaging" = true ] && echo true || echo false)")"
echo "release=$release"
echo "version=$version"
echo "last=$last"
