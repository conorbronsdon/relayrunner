# Modeling brief: Router waiting line (Specular Lite)

Source: relayrunner `apps/api/src/durable-objects/router.ts` at `70f63fc` (main, Nov 30 2026). No local changes to the target.

## 1. System overview

- **What**: the Router Durable Object (one per workspace) picks a runner for each relay job. When every machine that fits is busy, the job waits in a line (`wait:<id>` keys) and `drain()` hands it to the first machine with a free slot.
- **Category B (concurrent, single process).** One Durable Object handles one event at a time, but any `await` on D1 or on another object's RPC (MachineLink, StrandedJob) lets other events run before it resumes. Storage awaits keep the input gate closed. `blockConcurrencyWhile` is exclusive.
- **Concurrency sources for drain()**: `alarm()` (router.ts:688), `claim()` of any job (router.ts:1193+), `requeue()` (router.ts:569), `requeueSent()` (router.ts:591), and the drain inside `decide()` (router.ts:356+). Any two can overlap.
- **Guards the code already has**: `reserve()` re-reads `wait:<id>` under the lock (router.ts:1021-1025) and `noMachine()`'s give-up branch re-reads under the lock (router.ts:630-634). The comment at router.ts:1022 names the case: "another drain may have given the waiting job a machine since".

## 2. Scenarios

### Scenario 1: a drain acts on its listed copy after another drain moved the job

**Mechanism**: drain() lists the line once (router.ts:484), then awaits RPCs per entry. It later writes the listed copy back without re-reading it.

**Evidence (code analysis)**:

- router.ts:484 `storage.list` snapshot, then router.ts:498 `await this.pickMachine(...)`, which awaits D1 (router.ts:859) and `MACHINE_LINK.status()` RPCs (router.ts:967).
- router.ts:1025 `if (waiting && !waitingNow) return null` makes `pickMachine` fall through to `unavailableMachines()` (routing.ts:503), which is `null` for online, unpaused machines.
- router.ts:504 reads a `null` pick as `none = true` ("no machine online").
- router.ts:623-626 `noMachine()` then does `put(WAIT_KEY + entry.id, { ...entry, noMachineSince: now })` with no lock and no re-read. Same for the clearing put at router.ts:619-621.

**Affected code paths**: `drain`, `pickMachine`, `reserve`, `noMachine`, `handOff`.

**Suggested modeling**: one job; split drain into List | Ask (status RPC) | Reserve (locked) | HandOff (RPC) | NoMachine (write). 2-3 overlapping drains, 2 machines with one slot each, machines free up nondeterministically.

**Priority**: High. A job written back into line after its route was made can be sent to a second machine.

### Scenario 2: tellWaiting read-modify-write (code review only)

`tellWaiting()` reads `WAITING_TOLD_KEY`, awaits `setWaiting` RPCs, then writes it (router.ts:663-685). Two overlapping drains can each send counts and the older one can win the final write, so a machine's "N jobs waiting" badge can be stale until the next change. **Priority: Low** (display only; the next drain corrects it). Not modeled.

## 3. Modeling recommendations

### 3.1 Model

- The waiting entry (present, `noMachineSince` set), the route's machine, MachineLink's free slot, sends to machines, and the no_machine end.
- Drain split at its RPC awaits, with the locked `reserve()` as one atomic step.
- The 5-minute give-up as a nondeterministic "time is up" choice (over-approximates timing).

### 3.2 Do not model

- Runner-order walk (`decideRoute`): already covered by docs/specs/router-walk.
- Label matching, sharing (`admits`), GitHub API limits: pure functions, better as property tests.
- MachineLink's own hold bookkeeping and the CLI: covered by docs/specs/machine-slots.
- Re-runs (`Rerun`) and `requeueSent` counting: same snapshot pattern, left for a follow-up.

## 4. Proposed properties

- **OneMachine**: a job is sent to at most one machine.
- **LineOrRoute**: a job is never both in the line and on a route (what `reserve()`'s locked move intends).
- **NoEndAfterSend**: a job already sent is never ended as `no_machine`.

## Defect ledger

| id  | scenario | claim                                                                                                          | source                       | status           |
| --- | -------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------- | ---------------- |
| D-1 | 1        | noMachine's unlocked put writes a handed-off job back into line, so a later drain sends it to a second machine | router.ts:623-626, 1025, 504 | to check         |
| D-2 | 1        | the same written-back entry can later be ended as no_machine after it was sent                                 | router.ts:627-638            | to check         |
| D-3 | 2        | tellWaiting's last write can be the older count                                                                | router.ts:663-685            | code review only |
