# Router walk (TLA+)

A model of `decideRoute` (`apps/api/src/routing/routing.ts`): how the Router walks a workspace's
runner order and picks the runner for one relay job. TLC checks it for every runner order a
workspace can save (64 with four providers), every combination of providers a relay names (16),
public and private repos, and every answer the outside checks can give (machine free, full or
none; minutes or spend limit hit; provider can't see the repo, missed it lately, or is unhealthy).
That's 34,546 states, checked in about a second.

```sh
pnpm check:specs
```

## What's modelled

| Spec              | Code                                                                |
| ----------------- | ------------------------------------------------------------------- |
| `Init`            | the inputs: `order`, the relay's labels (`job[key]`), `job.private` |
| `Walk`            | one pass of `for (const step of order.steps)`                       |
| `\E pick \in …`   | `await pickMachine()`                                               |
| `\E over \in …`   | `minutesCheck`, `spendLimit`, `starts`, `held`                      |
| `\E access \in …` | `await access(key)`                                                 |
| `\E sick \in …`   | `await health(key, label)`                                          |
| `Skip(k, r)`      | `skipped.push({ key, reason })`                                     |
| `Choose(k)`       | `return { runner, step: key, skipped }`                             |
| `Finish`          | the fallback after the loop, or `runner: null`                      |

Four providers stand in for all of them: `machine`, `github`, `blacksmith` (access, limit and
health checks) and `boat` (the same, and it skips public repos). Not modelled: providers the order
leaves out (`notInOrder`), `auto` sizes, `too_many_labels`, and personal-account skips.

## Rules checked

- `OnlyOrderedAndConfigured`: never a provider the order leaves out or the relay doesn't name.
- `PublicRepoSafe`: a public repo never reaches a machine or Boat.
- `RespectsLimits`: a provider past a limit or without access never gets the job, not even as the
  fallback.
- `FirstFit`: a normal pick is the first step that could take the job, and `skipped` lists exactly
  the steps above it.
- `FallbackOnlyWhenStuck`: the fallback only runs when every step was skipped, and only picks an
  unhealthy or recently-missed provider.
- `FailOnlyWhenNothingFits`: "No runner available" only when nothing could take the job.
- `AlwaysDecides` (liveness): every walk ends with a decision.

## Results

| Config          | Result                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `Today`         | passes, 34,546 states                                                                                                          |
| `BuggyFallback` | `RespectsLimits` broken in 3 steps: GitHub over its limit is skipped, then picked anyway by a fallback that also counts limits |

`BuggyFallback` is a deliberate mistake, there to show what a counterexample looks like.
