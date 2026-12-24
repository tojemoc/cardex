#!/usr/bin/env bash
set -euo pipefail

tag="${1:-}"
if [[ -z "$tag" ]]; then
  echo "Usage: assert-production-release.sh <release-tag>" >&2
  exit 2
fi

git fetch --tags origin
latest="$(git tag --list 'v*' --sort=-version:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1 || true)"
if [[ "$latest" != "$tag" ]]; then
  echo "Release $tag is superseded by $latest; refusing to change production." >&2
  exit 1
fi
