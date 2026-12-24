#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: prepare-release.sh <patch|minor|major> <latest-tag> <release-published>" >&2
  exit 2
fi

bump="$1"
latest_tag="$2"
release_published="$3"

if [[ ! "$bump" =~ ^(patch|minor|major)$ ]]; then
  echo "Invalid bump '$bump'; expected patch, minor, or major" >&2
  exit 2
fi
if [[ "$release_published" != "true" && "$release_published" != "false" ]]; then
  echo "Invalid release-published value '$release_published'; expected true or false" >&2
  exit 2
fi

json_version() {
  node -e "const data=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(data.version)"
}

reused=false
if [[ -n "$latest_tag" && "$release_published" == "false" ]]; then
  if [[ "${GITHUB_RUN_ATTEMPT:-1}" == "1" ]]; then
    echo "Release $latest_tag has no published GitHub release. Re-run the failed jobs on its original workflow run, or resolve that release state before starting another release." >&2
    exit 1
  fi

  version="${latest_tag#v}"
  sha="$(git rev-parse "${latest_tag}^{}")"
  if ! git merge-base --is-ancestor "$sha" HEAD; then
    echo "Release $latest_tag is not contained in main; refusing to resume it" >&2
    exit 1
  fi

  package_version="$(git show "$sha:package.json" | json_version)"
  lock_version="$(git show "$sha:package-lock.json" | json_version)"
  if [[ "$package_version" != "$version" || "$lock_version" != "$version" ]]; then
    echo "Release $latest_tag version files do not match $version" >&2
    exit 1
  fi

  echo "Reusing unfinished release commit $latest_tag"
  reused=true
else
  npm version "$bump"
  version="$(node -p "require('./package.json').version")"
  sha="$(git rev-parse HEAD)"
fi

{
  echo "version=$version"
  echo "tag=v$version"
  echo "sha=$sha"
  echo "reused=$reused"
} >> "${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"
