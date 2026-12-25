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
if [[ -z "${GITHUB_RUN_ID:-}" ]]; then
  echo "GITHUB_RUN_ID is required" >&2
  exit 2
fi

json_version() {
  node -e "const data=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(data.version)"
}

create_version_commit() {
  local message
  message="$(printf '%%s\n\nRelease-Run-Id: %s' "$GITHUB_RUN_ID")"
  npm version "$bump" -m "$message"
  version="$(node -p "require('./package.json').version")"
  sha="$(git rev-parse HEAD)"
}

reused=false
if [[ -n "$latest_tag" && "$release_published" == "false" ]]; then
  version="${latest_tag#v}"
  sha="$(git rev-parse "${latest_tag}^{}")"
  head_sha="$(git rev-parse HEAD)"

  if ! git merge-base --is-ancestor "$sha" HEAD; then
    echo "Release $latest_tag is not contained in main; refusing to continue" >&2
    exit 1
  fi

  if [[ "${GITHUB_RUN_ATTEMPT:-1}" != "1" ]]; then
    release_run_id="$(git log -1 --format=%B "$sha" | sed -n 's/^Release-Run-Id: //p' | head -1)"
    if [[ "$release_run_id" != "$GITHUB_RUN_ID" ]]; then
      echo "Release $latest_tag belongs to a different workflow run; refusing to adopt it" >&2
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
  elif [[ "$sha" == "$head_sha" ]]; then
    echo "Release $latest_tag has no published GitHub release. Re-run the failed jobs on its original workflow run, or advance main with a fix before starting another release." >&2
    exit 1
  else
    echo "Release $latest_tag is unpublished and behind main; treating it as abandoned and releasing forward"
    create_version_commit
  fi
else
  create_version_commit
fi

{
  echo "version=$version"
  echo "tag=v$version"
  echo "sha=$sha"
  echo "reused=$reused"
} >> "${GITHUB_OUTPUT:?GITHUB_OUTPUT is required}"
