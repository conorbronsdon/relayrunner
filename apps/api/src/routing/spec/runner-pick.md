# Runner pick spec

This is the human-written spec for how the Router picks a runner for a shaped relay job. The TLA+ model in `RunnerPick.tla` is generated from it and checked with everystate (see [Running the model](#running-the-model)). When the spec and the model disagree, fix the model to match the spec, and change the spec only when the intended behaviour changes.

The spec describes what the pick must guarantee, not how the code does it. It names the functions each step stands for so a reader can check the model against the code.

## Scope

The spec covers a relay job that asks for a runner by its shape: the `os`, `arch` and `cpus` inputs the workflow passes to `relay.yml`.

```yaml
jobs:
  relay:
    uses: relayrunner/actions/.github/workflows/relay.yml@v1
    with:
      os: linux
      cpus: 4
```

The Router chooses both the provider and its runner from the shape and the workspace's runner order.

It leaves out:

- Relays that name a provider and its labels (`github: ubuntu-latest`, `depot: depot-ubuntu-24.04`), including a shaped relay that also names some.
- How GitHub hands the relay job to the pick runner: JIT registration, wrong-job claims, replacement runners and the sweep. That promise ("every relay is answered") gets its own spec.
- Auto jobs and the Router page's settings for them: a job's size and provider to try first (`auto_job`), and the workspace's default size (`workspace.autoSize`). The spec assumes none of them is set.
- Automatic retries and re-runs (`retryOrder`, `Router.reroute`).
- Label strings, prices, the reasons' wording and how `noRunnerReason` ranks them.
- Reads that change in the middle of one pick. Each pick sees one snapshot of every provider's condition.

## Terms

- **Provider**: `machine` (self-hosted machines), `github` (GitHub-hosted) or a hosted provider such as Blacksmith or Depot.
- **Runner order**: the workspace's ordered list of provider steps. A provider appears in it at most once.
- **Platform**: one of `linux`, `arm`, `macos`, `macos-intel`, `windows`, `windows-arm`.
- **Size**: a runner's vCPUs.
- **Machine place**: a machine runs a job either on itself or in its VM. Each place has its own OS, arch and CPU count.
- **Slot**: one job a machine can run at a time. A machine has one or more.
- **Hold**: a slot a pick has reserved on a machine for a job that hasn't started yet. A hold lapses after 10 minutes (`ROUTE_HOLD_MS`).
- **Starter**: the GitHub account that started the run, and the one that started this attempt.

## Inputs

### The job

| Input      | Values                                         | Code                    |
| ---------- | ---------------------------------------------- | ----------------------- |
| `os`       | `linux`, `macos`, `windows`, or not set        | `relayShape`            |
| `arch`     | `x64`, `arm64`, or not set                     | `relayShape`            |
| `cpus`     | a positive whole number, or not set            | `relayShape`            |
| `private`  | whether the repo is private                    | `RouteRequest.private`  |
| `personal` | whether the repo belongs to a personal account | `RouteRequest.personal` |
| `starter`  | who started the run and the attempt            | `JobStarters`           |

At least one of `os`, `arch` and `cpus` is set. A relay with none of them is out of scope.

### The workspace

| Input   | Meaning          | Code              |
| ------- | ---------------- | ----------------- |
| `order` | the runner order | `readRunnerOrder` |

### The world

| Input           | Meaning                                                                 | Code                              |
| --------------- | ----------------------------------------------------------------------- | --------------------------------- |
| `Catalog[p]`    | the (platform, size) pairs hosted provider `p` sells                    | `labelForShape`, `sellsPlatform`  |
| `SkipsPublic`   | hosted providers that never run public repos                            | `SKIPS_PUBLIC_REPOS`              |
| `SkipsPersonal` | hosted providers that only run organizations' repos                     | `SKIPS_PERSONAL_ACCOUNTS`         |
| `Machines`      | each machine's places, slots, sharing (`anyone` or `only_me`) and owner | `Candidate`                       |
| `Condition[p]`  | provider `p`'s condition at the moment of the pick (below)              | the checks `decideRoute` is given |

A provider's condition stands for everything the pick reads about it besides the job's shape. The model chooses it freely for every pick.

| Condition   | Stands for                                                                              | Applies to                           |
| ----------- | --------------------------------------------------------------------------------------- | ------------------------------------ |
| `Ok`        | nothing stops the provider                                                              | all hosted providers and `github`    |
| `Blocked`   | a minutes, spend or start limit, the provider holding the job, or no access to the repo | all hosted providers and `github`    |
| `Missed`    | the provider can see the repo but recently missed one of its jobs                       | hosted providers other than `github` |
| `Unhealthy` | the provider has been slow to pick up jobs of this runner type                          | hosted providers other than `github` |

## Definitions

**R1. Wanted size.** `want` is `cpus` when the relay sets it, and 2 when it doesn't. (`autoPick`)

**R2. Platform.** The platform comes from `os` and `arch`, where an unset `os` means Linux (`shapePlatform`):

| `os`               | `arch` not set | `x64`         | `arm64`       |
| ------------------ | -------------- | ------------- | ------------- |
| not set or `linux` | `linux`        | `linux`       | `arm`         |
| `macos`            | `macos`        | `macos-intel` | `macos`       |
| `windows`          | `windows`      | `windows`     | `windows-arm` |

**R3. Hosted label.** A hosted provider's runner for the job is the smallest size it sells on the platform that is at least `want`. When it sells none, the provider has no runner for the job. GitHub sells public repos bigger standard runners, so a public repo's job uses that catalog (`PublicCatalog`). (`labelForShape`)

**R4. Machine fit.** A machine place fits the job when its OS is the job's `os` (Linux when unset), its arch is the job's `arch` when one is set, and it has at least `cpus` CPUs or an unknown count. A relay with no `cpus` fits a machine of any size. A machine fits when either of its places fits. (`machineWant`, `fits`)

**R5. Sharing.** A machine shared with `anyone` admits every job. A machine shared `only_me` admits a job only when its owner started the run and either started this attempt or the attempt is a re-run. (`admits`)

## Each step's verdict

The pick gives each step of the order one verdict: `Fits`, `Full`, `Soft` or `Hard`. The checks run in the order listed, and the first that applies decides.

**R6. Machine step.**

1. The repo is public: `Hard` (`public_repo`).
2. No machine fits the job (R4): `Hard` (`no_machine`).
3. Every fitting machine refuses the job's starter (R5): `Hard` (`machine_not_shared`).
4. Every fitting, admitting machine is paused: `Hard` (`machine_paused`).
5. An online, unpaused, fitting, admitting machine has a free slot and the pick takes its hold: `Fits`.
6. Some online, unpaused, fitting, admitting machine exists, but every one is full or refuses the hold: `Full` (`machine_full`).
7. Otherwise, for example when every fitting machine is offline: `Hard` (`no_machine`).

**R7. GitHub step.**

1. GitHub has no runner for the job (R3): `Hard` (`no_size`).
2. Its condition is `Blocked`: `Hard`.
3. Otherwise: `Fits`.

**R8. Hosted provider step.**

1. The repo is public and the provider is in `SkipsPublic`: `Hard` (`public_repo`).
2. The repo is personal and the provider is in `SkipsPersonal`: `Hard` (`personal_account`).
3. The provider has no runner for the job (R3): `Hard` (`no_size`).
4. Its condition is `Blocked`: `Hard`.
5. Its condition is `Missed` or `Unhealthy`: `Soft`.
6. Otherwise: `Fits`.

## The decision

**R9.** The pick walks the order from the top and routes the job to the first step whose verdict is `Fits`. A hosted step answers with its runner from R3. The machine step answers with a route to the machine it held.

**R10.** When no step fits, and some hosted step is `Unhealthy`, the job goes to the first `Unhealthy` step. Otherwise, when some step is `Missed`, it goes to the first `Missed` step. An `Unhealthy` step wins over a `Missed` step that comes earlier in the order.

**R11.** When no step fits and none is `Soft`, but the machine step is `Full`, the job waits in the Router's line for a machine slot. (`waitsForMachine`, `Router.wait`)

**R12.** Otherwise every step is `Hard`, and the relay fails with a reason.

**R13.** A soft fallback (R10) wins over waiting (R11). A job with an unhealthy provider and a full machine goes to the provider.

## Machines, holds and the waiting line

Each workspace has its own Router, and a machine can be in several workspaces. Picks from different Routers run at the same time.

**R14. Choosing and holding are separate steps.** A pick first chooses a machine from the snapshot its Router has, which may be out of date. It then asks the machine to take a hold. The machine grants the hold only when its live holds plus its running jobs leave a slot free, and that check-and-take happens as one step. When the machine refuses, the pick chooses again without it. (`chooseMachine`, `takeHold`, `chooseAndHold`)

**R15. Which machine.** Among the machines that could take the job, the pick prefers the starter's own machines, then the one picked least recently. (`chooseMachine`)

**R16. Waiting.** A waiting job waits only for a machine. It doesn't walk the order again, so a hosted provider that becomes `Ok` later doesn't take it.

**R17. Draining.** When the Router drains the line, it tries the waiting jobs longest-waiting first. Once a job finds no free machine, later jobs that want the same machines skip their turn in that drain. (`Router.drain`)

**R18. Giving up.** A waiting job that no machine can take for a while, because every machine that fits and admits it is offline or paused, is ended with `no_machine`. Any waiting job is dropped after 24 hours (`ROUTE_TTL_MS`).

**R19. Lapsing.** A hold lapses when its job starts on the machine or after `ROUTE_HOLD_MS`, whichever comes first. The model assumes a job whose hold lapsed never starts (see [Findings](#findings)).

## Properties

These are what the model checker checks. Each one names the rules it rests on.

### The right runner

**P1. Right platform.** A hosted pick's runner is on the job's platform. A machine pick's place has the job's OS and, when the job sets one, its arch. (R2, R4)

**P2. Smallest that fits.** A hosted pick's runner is the smallest size its provider sells on the platform that is at least `want`. (R1, R3)

**P3. Enough CPUs.** A machine pick's place has at least `cpus` CPUs, or an unknown count. (R4)

**P4. Never too small.** A provider with no runner of at least `want` on the platform is never picked. (R3, R7, R8)

**P5. Only in the order.** The job only goes to a provider in the workspace's order. (R9)

**P6. First fit.** When the job goes to a `Fits` step, no earlier step of the order was `Fits`. (R9)

**P7. Hard is final.** The job never goes to a step whose verdict was `Hard`. (R6–R8)

**P8. Soft only as a last resort.** The job goes to a `Soft` step only when no step was `Fits`, and then to the step R10 names. (R10)

**P9. Fail only when nothing can take it.** The relay fails only when every step was `Hard`. (R11, R12)

**P10. Public repos never reach machines.** A public repo's job never goes to a machine, even by waiting. (R6)

**P11. Sharing respected.** A machine only gets jobs it admits. (R5)

### Machines

**P12. No overbooking.** For every machine at every moment, its live holds plus its running jobs are at most its slots, across all workspaces. (R14, R19)

**P13. One answer per job.** Each job is routed, waits, or fails exactly once, and a waiting job is routed at most once. (R9–R12, R17)

**P14. Waiting jobs are eventually routed.** If a machine that fits and admits a waiting job keeps coming back online with a free slot, the job is eventually routed or reaches its 24-hour limit. This needs fairness on draining, on jobs finishing and on holds lapsing. (R16–R19)

**P15. First in line.** Of two waiting jobs in one workspace that want the same machines, the one that started waiting first is routed first. (R17)

P14 assumes a job's pick always gets to finish, and that a Router keeps draining its line while a machine keeps coming back with a free slot (strong fairness). With a finite number of jobs, other workspaces can't take a waiting job's slots forever, so the model doesn't show starvation across workspaces.

## Running the model

```sh
apps/api/src/routing/spec/check.sh
```

The script runs each configuration below and expects it to pass, then runs each mutation and expects it to fail. It exits non-zero when any result differs. To run one configuration, use `npx everystate -workers auto -config <file>.cfg <module>.tla` from this folder.

| Configuration    | What it checks                                                                                                                                                       | States    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `MCDecide.cfg`   | P1–P13 for one job, over every shape, repo, starter, provider condition, two runner orders, and each machine online, offline or paused with any number of busy slots | 1,826,400 |
| `MCMachines.cfg` | P1–P13 and P15 with three jobs from two workspaces contending for two one-slot machines that go offline, come back, pause and unpause                                | 1,455,552 |
| `MCLiveness.cfg` | P14, and that every job is answered, with two jobs and one machine that comes and goes                                                                               | 2,700     |

Each `MC*.tla` module sets the constants: the providers, what each sells, the machines and the jobs. The model was last confirmed against the code at commit `49cff738`.

## Model bounds

- Providers: `machine`, `github` and two hosted providers, one in `SkipsPublic` and one in `SkipsPersonal`.
- Platforms: `linux`, `arm`, `macos`.
- Sizes: 2, 4 and 8.
- Machines: a Mac with a Linux VM of unknown size and one slot, shared `only_me`, and a 2-CPU Linux machine with two slots shared with `anyone`. The contention model uses two one-slot Linux machines.
- Workspaces: one for the decision model, two for the contention model.
- Jobs: one in the decision model; three in the contention model, each with a fixed shape.

The model leaves out which machine a pick prefers (R15). A pick may try any candidate, which covers every out-of-date view a Router could have.

## Mutations to confirm the checks can fail

Each of these is a `.cfg` in `mutations/` that sets the model's `Mutation` constant, and each must make the named property fail.

| Mutation                                              | File                   | Fails |
| ----------------------------------------------------- | ---------------------- | ----- |
| The machine grants a hold without checking its slots  | `HoldWithoutCheck.cfg` | P12   |
| R3 picks the largest size instead of the smallest     | `LargestSize.cfg`      | P2    |
| R4 ignores `cpus`                                     | `IgnoreCpus.cfg`       | P3    |
| R6 skips the public-repo check                        | `NoPublicCheck.cfg`    | P10   |
| R10 picks the first `Soft` step in order, either kind | `SoftFirstAny.cfg`     | P8    |
| R11 runs before R10                                   | `WaitBeforeSoft.cfg`   | P8    |
| The Router never drains its line                      | `NoDrain.cfg`          | P14   |

## Checking the real code

`conformance.test.ts` runs the real Router against the model. Each scenario sets up machines, hosted providers and jobs, runs real picks, records what happened as a trace in the model's terms, and asks everystate whether the model allows that run (`everystate conform`). It runs with the rest of the tests:

```sh
pnpm vitest run apps/api/src/routing/spec/conformance.test.ts
```

What is real and what stands in:

| Part                                                                                                  | In the test                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Router Durable Object: `route`, `decideRoute`, `pickMachine`, `reserve`, the waiting line and `drain` | Real, one per workspace, two workspaces                                                                                                                    |
| MachineLink holds (`reserve`, `takeHold`, `dropHold`)                                                 | Real. Calls to one machine run one at a time, as a Durable Object's input gate keeps them                                                                  |
| The job's labels and size (`autoPick`, `resolveAutoInputs`, `labelForShape`)                          | Real, with the Router's input built the way `pick-runner.ts` builds it                                                                                     |
| Machines, workspaces, members and runner orders                                                       | Rows in the test D1 database                                                                                                                               |
| Provider conditions                                                                                   | Set through the Router's own records: `providerMissed` for Missed, `updateHealth` with missed jobs for Unhealthy, and the org's installed Apps for Blocked |
| A machine's live status                                                                               | Stand-in: its socket isn't there, so the test says whether it's online and how many slots are busy                                                         |
| GitHub                                                                                                | Stand-in: installed Apps and repo access                                                                                                                   |

Where the trace comes from:

- `decideRoute` reports every walk through `pick-trace.ts`, with every skipped step, including the ones a fallback's or a wait's decision leaves out. Nothing watches in production.
- The MachineLink stand-in records each hold it grants or refuses, and the holds every machine has after it.
- The test records the steps it takes itself: picks starting, outside jobs finishing, jobs starting and finishing, and drains.

The model's catalog comes from `labelForShape` for each scenario, so the test checks the Router against the catalog the code has today. A mistake in the catalog itself isn't caught.

The scenarios are 13 written ones (a free machine, the Mac's VM, sharing, public repos, personal accounts, fallbacks, a blocked provider, a paused machine, a failure, waiting and draining, a race between two workspaces, and first in line) and 60 random single picks from a fixed seed. Each passes when everystate says the trace conforms. A failure prints the observation the model refused, the closest steps it allows, and the whole trace. `RUNNER_PICK_TRACES=<file>` writes every scenario's trace to a file.

To confirm the test can fail, these changes to the real code were each made and undone. Each made the scenarios named fail:

| Change                                                   | Fails                                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `takeHold` ignores the machine's slots                   | Two workspaces race for one free slot                                                 |
| The fallback takes the first soft step of either kind    | An unhealthy provider goes before an earlier one that missed, and one random scenario |
| The machine step skips the public-repo check             | A public repo skips machines and Boat                                                 |
| A trace claims Blacksmith took a job a free machine took | The trace is refused (a test of its own)                                              |

The test leaves out GitHub's minutes limit (GitHub is always Ok), machines changing status during a pick, holds lapsing, and waiting jobs giving up.

## Findings

**A job that starts after its hold lapsed can overbook a machine.** A pick holds a slot for 10 minutes (`ROUTE_HOLD_MS`). `Router.claim` still hands a route to its machine when the job's `queued` webhook arrives later than that, because it only rejects a route after 24 hours, and `MachineLink.send` doesn't check slots. `LateStart.cfg` allows this and breaks P12:

1. Job 1's pick holds the only slot on m1.
2. Job 1's `queued` webhook is late, and the hold lapses.
3. Job 2's pick sees m1 free and holds the slot.
4. Job 1's webhook arrives, and the Router sends it to m1 as well. m1 now has two jobs for one slot.

The main configurations assume a job always starts within `ROUTE_HOLD_MS`. Whether this matters depends on what a machine does with a job beyond its slots, which the model doesn't cover.
