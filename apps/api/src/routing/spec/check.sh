#!/bin/sh
# Model-checks RunnerPick.tla: MCRunnerPick.cfg must pass, and each mutation must fail with an
# invariant violation (exit 12). Then checks the real Router against the model
# (conformance.test.ts).
set -u
cd "$(dirname "$0")"
failed=0

expect() { # exit code, config
  npx everystate -config "$2" MCRunnerPick.tla > /dev/null 2>&1
  code=$?
  if [ "$code" -eq "$1" ]; then
    echo "ok    $2 (exit $code)"
  else
    echo "FAIL  $2: exit $code, expected $1"
    failed=1
  fi
}

expect 0 MCRunnerPick.cfg
expect 12 mutations/LargestSize.cfg
expect 12 mutations/IgnoreCpus.cfg
expect 12 mutations/IgnoreDown.cfg

# The real Router against the model (trace conformance).
if (cd ../../../../.. && pnpm vitest run apps/api/src/routing/spec/conformance.test.ts > /dev/null 2>&1); then
  echo "ok    conformance.test.ts"
else
  echo "FAIL  conformance.test.ts: run it with pnpm vitest to see which scenario"
  failed=1
fi

exit $failed
