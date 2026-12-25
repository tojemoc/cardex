#!/usr/bin/env bash
set -euo pipefail

tag="${1:-}"
if [[ -z "$tag" ]]; then
  echo "Usage: assert-production-release.sh <release-tag>" >&2
  exit 2
fi

git fetch --tags --force origin
latest="$(git tag --list 'v*' --sort=-version:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1 || true)"
if [[ "$latest" != "$tag" ]]; then
  echo "Release $tag is superseded by $latest; refusing to change production." >&2
  exit 1
fi

tag_sha="$(git rev-parse "${tag}^{}")"
head_sha="$(git rev-parse HEAD)"
if [[ "$tag_sha" != "$head_sha" ]]; then
  echo "Release $tag points to $tag_sha, not the checked out release commit $head_sha; refusing to continue." >&2
  exit 1
fi
