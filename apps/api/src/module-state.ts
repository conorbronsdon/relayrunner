// State an isolate keeps in memory that a test file must not inherit. A Vitest worker runs its
// files on one module graph (vitest.config.ts, isolate: false), so a module-level value outlives
// the file that set it. Each owner registers how to clear its own value here, and
// tests/setup-test-state.ts clears them all before every file.
//
// Nothing here imports app code, because the root tsconfig typechecks this module for the tests
// folder, and the Worker types are not available there.
const resets = new Set<() => void>();

/** Registers a reset to run between test files, and returns it, so the owner can also call it. */
export function forgetBetweenFiles(reset: () => void) {
  resets.add(reset);
  return reset;
}

/** Clears every value registered here. */
export function forgetModuleState() {
  for (const reset of resets) reset();
}
