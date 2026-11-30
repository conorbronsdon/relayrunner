#!/usr/bin/env bash
# Model-checks the TLA+ specs in docs/specs with TLC and compares each config's result with the
# `\* expect:` line at its top: `pass`, or the name of the invariant TLC should find broken.
# Needs Java 11+. Downloads tla2tools.jar once into ~/.cache/tla.
set -euo pipefail
VERSION=1.8.0
JAR="${HOME}/.cache/tla/tla2tools-${VERSION}.jar"
if [ ! -f "$JAR" ]; then
  mkdir -p "$(dirname "$JAR")"
  curl -fsSL -o "$JAR" "https://github.com/tlaplus/tlaplus/releases/download/v${VERSION}/tla2tools.jar"
fi
cd "$(dirname "$0")/../docs/specs"
status=0
for cfg in */*.cfg; do
  dir=$(dirname "$cfg")
  spec=$(basename "$cfg" .cfg); spec=${spec%%_*}
  expect=$(sed -n 's/^\\\* expect: //p' "$cfg")
  out=$(cd "$dir" && java -XX:+UseParallelGC -jar "$JAR" -config "$(basename "$cfg")" -workers auto \
    -noGenerateSpecTE -cleanup -metadir "$(mktemp -d)" "$spec.tla" 2>&1 || true)
  if grep -q "No error has been found" <<<"$out"; then got=pass
  else got=$(sed -n 's/^Error: Invariant \(.*\) is violated\./\1/p' <<<"$out" | head -1); fi
  if [ "$got" = "$expect" ]; then echo "ok    $cfg ($got)"
  else echo "FAIL  $cfg expected $expect, got ${got:-error}"; echo "$out" | tail -40; status=1; fi
done
exit $status
