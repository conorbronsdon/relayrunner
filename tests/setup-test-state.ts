// Test files share one module graph per Vitest worker (vitest.config.ts), so module-level state
// outlives the file that set it. Start every file from real state: no rows another file's database
// cached, and the real clock instead of one a file pinned (vi.setSystemTime pins the process
// clock). Vitest runs a setup file before it imports each test file, so a file that pins the clock
// at module load keeps its own pin.
import { vi } from "vitest";
import { forgetModuleState } from "../apps/api/src/module-state.ts";

forgetModuleState();
vi.useRealTimers();
