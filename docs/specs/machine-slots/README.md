# Machine slots (TLA+)

A model of how one connected machine's slots are shared out between the gateway (MachineLink,
`apps/api/src/durable-objects/machine-link.ts`) and the CLI (`apps/cli/src/connection.rs`), checked
with TLC, the TLA+ model checker. TLC tries every order the actions can happen in, on a small setup
(3 routes, 2 slots), and stops at the first state that breaks a rule.

Run it:

```sh
pnpm check:specs     # needs Java 11+; downloads tla2tools.jar once
```

## What's modelled

| Action in the spec | Code                                                                         |
| ------------------ | ---------------------------------------------------------------------------- |
| `Reserve(r)`       | `MachineLink.reserve` → `takeHold` (routing.ts)                              |
| `Send(r)`          | the `queued` webhook → Router claim → `MachineLink.run`                      |
| `Lapse(r)`         | a hold's `until` passing (`ROUTE_HOLD_MS`, 10 min)                           |
| `Receive`          | `MachineLink.webSocketMessage` → `handleFrame` (machine-session.ts), `onJob` |
| `CliRun`           | `start_job` in connection.rs: take a slot and send `status`, or refuse       |
| `CliStarted(r)`    | the runner reports Started                                                   |
| `CliFinish(r)`     | the job ends, its slot frees                                                 |
| `Disconnect`       | the socket drops (deploy, Wi-Fi, sleep); messages in flight are lost         |
| `Reconnect`        | the CLI reconnects and sends `hello`, then `status`                          |

The rules (invariants) TLC checks in every state:

- `NeverOverrun`: the machine never runs more jobs than it has slots.
- `NoWastedSend`: the gateway never sends a job the machine has to turn down. A turned-down job
  goes back in line (`Router.requeueSent`), and after `MAX_REQUEUES` (2) it ends as
  `runner_failed`.

## Results

| Config           | What it allows                      | Result                 |
| ---------------- | ----------------------------------- | ---------------------- |
| `Base`           | no drops, no lapses                 | passes (2,115 states)  |
| `Reconnect`      | the socket may drop and come back   | `NoWastedSend` broken  |
| `ReconnectFixed` | the same, with the hello fix        | passes (15,780 states) |
| `Lapse`          | a hold may run out before its start | `NoWastedSend` broken  |

`NeverOverrun` holds in every config: the CLI's own check in `start_job` always refuses a job past
its slots.

### The reconnect trace (18 steps, shortened)

1. Two routes reserve the machine's 2 slots, both jobs start running.
2. The socket drops and the CLI reconnects. Its first frames are `hello`, then `status running: 2`.
3. MachineLink handles `hello`. `handleFrame` sets `running: 0`.
4. **Before the `status` frame is handled**, another Router calls `reserve`. MachineLink sees
   1 hold + 0 running < 2 slots and grants it.
5. `status running: 2` arrives, too late. The job is sent, and the CLI refuses it: "already running
   2 jobs". The job goes back in line, using up one of its 2 requeues.

A deploy reconnects every machine at once, so this window opens on every busy machine at every
deploy.

**Fix modelled (`HelloFix`):** after `hello`, count the machine as full until its first `status`.
TLC finds no break with it. In code that's `running` left unknown in `handleFrame`'s hello branch
and `takeHold` treating unknown as full, or the CLI adding `running` to `hello`.

### The lapse trace

The hold runs out after `run` was sent but before the CLI took the job (a slow mint, or a late
`queued` webhook). Another route takes the slot, and one of the two jobs is refused. This is less
likely than the reconnect case; the spec documents it as the `Lapse` config.

## Changing the spec

Edit `MachineSlots.tla` when the slot rules change: an action per code path, a rule per thing that
must stay true. Add a `.cfg` with an `\* expect:` line (`pass`, or the invariant TLC should break),
and `pnpm check:specs` compares the two.
