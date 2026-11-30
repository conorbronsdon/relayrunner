#!/bin/sh
# Model-checks RunnerPick.tla: the three configurations must pass, and each mutation and the
# LateStart configuration must fail with the exit code shown (12 invariant, 13 liveness). Then
# checks the real Router against the model (conformance.test.ts).
set -u
cd "$(dirname "$0")"
failed=0

expect() { # exit code, config, module
  npx everystate -workers auto -config "$2" "$3" > /dev/null 2>&1
  code=$?
  if [ "$code" -eq "$1" ]; then
    echo "ok    $2 (exit $code)"
  else
    echo "FAIL  $2: exit $code, expected $1"
    failed=1
  fi
}

expect 0 MCDecide.cfg MCDecide.tla
expect 0 MCMachines.cfg MCMachines.tla
expect 0 MCLiveness.cfg MCLiveness.tla

expect 12 mutations/HoldWithoutCheck.cfg MCMachines.tla
expect 12 mutations/LargestSize.cfg MCDecide.tla
expect 12 mutations/IgnoreCpus.cfg MCDecide.tla
expect 12 mutations/NoPublicCheck.cfg MCDecide.tla
expect 12 mutations/SoftFirstAny.cfg MCDecide.tla
expect 12 mutations/WaitBeforeSoft.cfg MCDecide.tla
expect 13 mutations/NoDrain.cfg MCLiveness.tla

expect 12 LateStart.cfg MCMachines.tla

# The real Router against the model (trace conformance).
if (cd ../../../../.. && pnpm vitest run apps/api/src/routing/spec/conformance.test.ts > /dev/null 2>&1); then
  echo "ok    conformance.test.ts"
else
  echo "FAIL  conformance.test.ts: run it with pnpm vitest to see which scenario"
  failed=1
fi

exit $failed
