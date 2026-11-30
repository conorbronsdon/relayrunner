#!/usr/bin/env bash
# Runs the D-1 reproduction against the checked-out source, then removes the copy.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
here="$(cd "$(dirname "$0")" && pwd)"
dest="$root/apps/api/src/durable-objects/router.specular-repro.test.ts"
cp "$here/drain-race.test.ts" "$dest"
trap 'rm -f "$dest"' EXIT
cd "$root" && timeout 300 npx vitest run "$dest"
