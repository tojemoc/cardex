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
if [[ -z "${GITHUB_SHA:-}" ]]; then
  echo "GITHUB_SHA is required" >&2
  exit 2
fi
if ! git cat-file -e "${GITHUB_SHA}^{commit}" 2>/dev/null; then
  echo "Original workflow commit $GITHUB_SHA is not available" >&2
  exit 1
fi
if ! git merge-base --is-ancestor "$GITHUB_SHA" HEAD; then
  echo "Original workflow commit $GITHUB_SHA is not contained in main; refusing to continue" >&2
  exit 1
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
if [[ -n "$latest_tag" ]]; then
  version="${latest_tag#v}"
  sha="$(git rev-parse "${latest_tag}^{}")"
  head_sha="$(git rev-parse HEAD)"

  legacy_published_tag=false
  if ! git merge-base --is-ancestor "$sha" HEAD; then
    package_version="$(json_version < package.json)"
    if [[ "$release_published" != "true" || "$package_version" != "$version" ]]; then
      echo "Release $latest_tag is not contained in main; refusing to continue" >&2
      exit 1
    fi
    legacy_published_tag=true
    echo "Release $latest_tag is published outside main; using main's matching package version as the release baseline"
  fi

  release_run_id="$(git log -1 --format=%B "$sha" | sed -n 's/^Release-Run-Id: //p' | head -1)"
  tag_was_at_dispatch=false
  if git merge-base --is-ancestor "$sha" "$GITHUB_SHA"; then
    tag_was_at_dispatch=true
  fi

  if [[ "${GITHUB_RUN_ATTEMPT:-1}" != "1" ]]; then
    if [[ "$release_run_id" == "$GITHUB_RUN_ID" ]]; then
      package_version="$(git show "$sha:package.json" | json_version)"
      lock_version="$(git show "$sha:package-lock.json" | json_version)"
      if [[ "$package_version" != "$version" || "$lock_version" != "$version" ]]; then
        echo "Release $latest_tag version files do not match $version" >&2
        exit 1
      fi

      echo "Reusing release commit $latest_tag"
      reused=true
    elif [[ "$legacy_published_tag" == false && "$tag_was_at_dispatch" == false ]]; then
      echo "Release $latest_tag was created after this workflow run started; refusing to mint another release from a superseded run" >&2
      exit 1
    fi
  fi

  if [[ "$reused" == false ]]; then
    if [[ "$release_published" == "false" ]]; then
      if [[ "$sha" == "$head_sha" ]]; then
        echo "Release $latest_tag has no published GitHub release. Re-run the failed jobs on its original workflow run, or advance main with a fix before starting another release." >&2
        exit 1
      fi

      echo "Release $latest_tag is unpublished and behind main; treating it as abandoned and releasing forward"
      create_version_commit
    else
      create_version_commit
    fi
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
