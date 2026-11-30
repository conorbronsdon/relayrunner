# Specular Lite report: Router waiting line

- **Target**: relayrunner `apps/api/src/durable-objects/router.ts`, revision `70f63fc` (main). The target code was not changed.
- **Scope**: overlapping `drain()` calls for a job waiting on a full machine (`drain`, `pickMachine`, `reserve`, `noMachine`, `handOff`).
- **Method**: Specular Lite (one agent; code analysis, TLA+ model, TLC, code-level reproduction). **Trace validation was not performed**: the model was not checked against recorded runs of the real code.
- **Files**: [modeling-brief.md](modeling-brief.md), [base.tla](base.tla), [MC.tla](MC.tla), configs `MC*.cfg`, [brief-coverage.md](brief-coverage.md), [defect-ledger.json](defect-ledger.json), TLC logs in `output/`, reproduction in `repro/`.

## Checks

Model bounds: one waiting job (already claimed), 2 machines with one slot each, 3 overlapping drains, machines free up in any order, the 5-minute timer as a free choice.

| Config                              | Properties                                      | Result                          | States |
| ----------------------------------- | ----------------------------------------------- | ------------------------------- | ------ |
| MC.cfg (today)                      | TypeOK, OneMachine, LineOrRoute, NoEndAfterSend | LineOrRoute violated (11 steps) | 1,711  |
| MC_hunt_one_invariant.cfg (today)   | OneMachine                                      | violated (15 steps)             | 37,499 |
| MC_hunt_end_after_send.cfg (today)  | NoEndAfterSend                                  | violated                        | 39,997 |
| MC_hunt_lockedput.cfg (repair idea) | all four                                        | no error, full search           | 44,606 |

A clean run only covers this model and these bounds.

## Reproduced bugs

### D-1: an overlapping drain writes a handed-off job back into line, and it goes to a second machine

- **Where**: router.ts:623-626 (`noMachine`'s unlocked `put`), reached through router.ts:1025 (`reserve` returns `null` when the job already left the line) and router.ts:504 (a `null` pick reads as "no machine online").
- **Trigger**: two drains overlap (for example the alarm and another job's `claim`). Drain B lists the line, then waits on `MachineLink.status()`. Drain A gives the job to m1 and sends it. B's `reserve` sees the job is gone and returns `null`; B treats that as "no machine online" and `noMachine` puts its listed copy back with `noMachineSince` set. Now the job is both in line and on m1's route. The next drain with a free machine (m2) makes a new route under the same id and sends the same GitHub job to m2.
- **TLC trace** (MC_hunt_one_invariant): Free(m1), Free(m2), List(alarm), Ask(alarm), List(claim), Reserve(alarm) -> m1, HandOff(alarm), Ask(claim), Reserve(claim) -> none, NoMachine(claim) puts the entry back, List/Ask/Reserve(later) -> m2, HandOff(later). `sent = {m1, m2}`.
- **Reproduction**: `bash .specular-lite/router-drain-2026-11-30/repro/run.sh` runs `repro/drain-race.test.ts` against the real `Router`, with the suite's test D1 and an exclusive `blockConcurrencyWhile` (stricter than the suite's stand-in). It holds drain B's `status()` answers until drain A has finished. **Result: 1 passed** (`output/repro.log`): `MachineLink.run` is called for job 42 on m1 and then on m2, and after drain B both `wait:<id>` and `route:<id>` exist.
- **Consequence shown**: the same job is sent to two machines. **Consequences inferred, not shown**: m2 mints a runner for a job GitHub gives to only one runner, so a slot sits busy for nothing; the route now names m2, so m1's finish and hold bookkeeping for that route no longer line up; MachineLink may later report the idle runner as "never started", which puts the job back in line again (requeueSent).
- **Severity**: Medium. Needs two drains to overlap while a waiting job gets a machine, which is common under load (every claim and every alarm drains). No data loss; wasted machine slots and confusing job history.
- **Novelty**: no issue or commit found for it. The reserve comment at router.ts:1022 already anticipates "another drain may have given the waiting job a machine", but noMachine's writes don't have the same re-read.

## Unconfirmed findings

### D-2: the written-back job can be ended as no_machine after it was sent (MASKED)

TLC violates NoEndAfterSend when the 5-minute timer is free. In the code, `StrandedJob` first checks the job is still queued on GitHub (stranded-job.ts:73) and does nothing if it isn't, so a job that started on m1 is not cancelled. It would only bite if the job is still queued 5 minutes later. Not reproduced.

## Other dispositions

- **D-3** (tellWaiting's last write may be older): code review only, display-only, not modeled. Needs more info.
- No model corrections were needed after reproduction: the test followed the TLC trace step for step.

## Repair idea (not applied)

`MC_hunt_lockedput.cfg` passes: have `noMachine` re-read `wait:<id>` inside `blockConcurrencyWhile` and write only if it is still there (the give-up branch already does). An alternative is for `pickMachine` to return a distinct "gone" answer when `reserve` finds the job already left the line, and for `drain` to skip it.

Do you want help fixing D-1?
