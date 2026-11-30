----------------------------- MODULE RouterWalk -----------------------------
(***************************************************************************)
(* How the Router picks a runner for one relay job.                       *)
(*                                                                         *)
(* This models decideRoute in apps/api/src/routing/routing.ts: walk the   *)
(* workspace's runner order top to bottom, skip a step for a reason, take *)
(* the first step that can run the job, and if nothing can, fall back to  *)
(* a provider skipped only for how it's been going (unhealthy, or a recent *)
(* miss in this repo).                                                     *)
(*                                                                         *)
(* The outside world (is a machine free? are GitHub minutes used up? can   *)
(* Blacksmith see the repo?) is the functions decideRoute is passed:       *)
(* pickMachine, githubUsage, access, health and the limit checks. In the   *)
(* spec each one is an \E: "the answer could be any of these". TLC tries  *)
(* every answer, for every order, for every job.                           *)
(*                                                                         *)
(* Kept to four providers that cover each kind of step:                    *)
(*   machine     connected machines (pickMachine)                          *)
(*   github      GitHub-hosted, with a minutes/spend limit                 *)
(*   blacksmith  a hosted provider with access, limit and health checks    *)
(*   boat        the same, and it skips public repos (SKIPS_PUBLIC_REPOS)  *)
(* All of a step's limits (free minutes, spend, Boat starts, Groundbox     *)
(* held) skip the same way, so they are one "limit" answer here.           *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    BuggyFallback   \* TRUE = a deliberately broken fallback, to see TLC catch it

Keys        == {"machine", "github", "blacksmith", "boat"}
Hosted      == {"blacksmith", "boat"}
SkipsPublic == {"boat"}

\* Every runner order a workspace can save: 1 to 4 distinct steps, in any order.
Orders == { s \in UNION { [1..n -> Keys] : n \in 1..Cardinality(Keys) } :
              \A a, b \in DOMAIN s : a # b => s[a] # s[b] }

VARIABLES
    order,     \* the workspace's runner order (resolveRunnerOrder)
    cfg,       \* the providers the relay names labels for (job.machine, job.github, ...)
    private,   \* job.private: public repos never go to a machine
    i,         \* which step of the order the walk is on (the for loop)
    skipped,   \* SkippedStep[]: what decideRoute returns as `skipped`
    why,       \* every step's outcome, kept even when the fallback trims `skipped`
    result,    \* "walking", the chosen provider, or "nothing" (runner: null)
    via        \* "pick" (first fit) or "fallback"

vars == <<order, cfg, private, i, skipped, why, result, via>>

Reasons == {"-", "not_configured", "public_repo", "machine_full", "no_machine",
            "limit", "no_access", "missed", "unhealthy", "chosen"}

TypeOK ==
    /\ order \in Orders
    /\ cfg \subseteq Keys
    /\ private \in BOOLEAN
    /\ why \in [Keys -> Reasons]
    /\ result \in Keys \cup {"walking", "nothing"}
    /\ via \in {"", "pick", "fallback"}

\* Every possible job, under every possible order.
Init ==
    /\ order \in Orders
    /\ cfg \in SUBSET Keys
    /\ private \in BOOLEAN
    /\ i = 1
    /\ skipped = <<>>
    /\ why = [k \in Keys |-> "-"]
    /\ result = "walking"
    /\ via = ""

\* skipped.push({ key, reason }) and move to the next step.
Skip(k, r) ==
    /\ skipped' = Append(skipped, [key |-> k, reason |-> r])
    /\ why' = [why EXCEPT ![k] = r]
    /\ i' = i + 1
    /\ UNCHANGED <<order, cfg, private, result, via>>

\* return { runner, step: key, skipped }
Choose(k) ==
    /\ result' = k
    /\ via' = "pick"
    /\ why' = [why EXCEPT ![k] = "chosen"]
    /\ UNCHANGED <<order, cfg, private, i, skipped>>

\* One pass of `for (const step of order.steps)`.
Walk ==
    /\ result = "walking"
    /\ i <= Len(order)
    /\ LET k == order[i] IN
        IF k \notin cfg THEN Skip(k, "not_configured")
        ELSE IF k = "machine" THEN
            IF ~private THEN Skip(k, "public_repo")
            ELSE \E pick \in {"route", "full", "none"} :          \* await pickMachine()
                    IF pick = "route" THEN Choose(k)
                    ELSE Skip(k, IF pick = "full" THEN "machine_full" ELSE "no_machine")
        ELSE IF k = "github" THEN
            \E over \in BOOLEAN :                                 \* minutesCheck / spendLimit
                IF over THEN Skip(k, "limit") ELSE Choose(k)
        ELSE \* a hosted provider
            IF ~private /\ k \in SkipsPublic THEN Skip(k, "public_repo")
            ELSE \E access \in {"ok", "missed", "none"} :         \* await access(key)
                IF access = "none" THEN Skip(k, "no_access")
                ELSE \E over \in BOOLEAN :                        \* minutes, spend, starts, held
                    IF over THEN Skip(k, "limit")
                    ELSE IF access = "missed" THEN Skip(k, "missed")
                    ELSE \E sick \in BOOLEAN :                    \* await health(key, label)
                        IF sick THEN Skip(k, "unhealthy") ELSE Choose(k)

\* After the loop: the fallback, or "No runner available".
Min(S) == CHOOSE x \in S : \A y \in S : x <= y
Finish ==
    /\ result = "walking"
    /\ i > Len(order)
    /\ LET at(r)    == { j \in 1..Len(skipped) : skipped[j].reason = r }
           unwell   == at("unhealthy") \cup (IF BuggyFallback THEN at("limit") ELSE {})
           fallback == IF unwell # {} THEN Min(unwell)
                       ELSE IF at("missed") # {} THEN Min(at("missed")) ELSE 0
       IN IF fallback > 0
            THEN /\ result' = skipped[fallback].key
                 /\ via' = "fallback"
                 /\ skipped' = SubSeq(skipped, 1, fallback - 1)  \* skipped.slice(0, fallback)
            ELSE /\ result' = "nothing"
                 /\ UNCHANGED <<via, skipped>>
    /\ UNCHANGED <<order, cfg, private, i, why>>

Next == Walk \/ Finish
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

(***************************************************************************)
(* Rules every decision must follow                                        *)
(***************************************************************************)
Done   == result # "walking"
Picked == Done /\ result # "nothing"
PosOf(k) == CHOOSE j \in DOMAIN order : order[j] = k
InOrder(k) == \E j \in DOMAIN order : order[j] = k

\* Never a provider the order leaves out, or one the relay doesn't name.
OnlyOrderedAndConfigured == Picked => (InOrder(result) /\ result \in cfg)

\* A public repo never reaches a machine, or a provider that skips public repos.
PublicRepoSafe == (Picked /\ ~private) => result \notin ({"machine"} \cup SkipsPublic)

\* A provider past its limit, or that can't see the repo, never gets the job,
\* not even as the fallback.
RespectsLimits == Picked => why[result] \notin {"limit", "no_access"}

\* A normal pick is the FIRST step that could take the job: every step above it
\* was skipped, and `skipped` lists exactly those.
FirstFit ==
    (Picked /\ via = "pick") =>
        /\ \A j \in 1..(PosOf(result) - 1) : why[order[j]] \notin {"-", "chosen"}
        /\ Len(skipped) = PosOf(result) - 1

\* The fallback only happens when every step was skipped, and only to a provider
\* skipped for how it's been going.
FallbackOnlyWhenStuck ==
    (Picked /\ via = "fallback") =>
        /\ \A j \in DOMAIN order : why[order[j]] # "-"
        /\ why[result] \in {"unhealthy", "missed"}

\* "No runner available" only when nothing, not even a fallback, could take it.
FailOnlyWhenNothingFits ==
    result = "nothing" =>
        /\ \A j \in DOMAIN order : why[order[j]] \notin {"-", "chosen", "unhealthy", "missed"}

\* Liveness: every walk finishes with a decision.
AlwaysDecides == <>Done

=============================================================================
