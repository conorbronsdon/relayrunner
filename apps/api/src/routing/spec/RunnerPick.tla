----------------------------- MODULE RunnerPick -----------------------------
(***************************************************************************)
(* How the Router picks a runner for a relay job that asks by its shape   *)
(* (os, arch, cpus). Generated from runner-pick.md: every R and P number  *)
(* below is that document's. The configurations set the constants in     *)
(* MC*.tla modules next to this one.                                       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS
  Hosted,          \* hosted providers other than GitHub, such as "blacksmith"
  OrderChoices,    \* the runner orders the checker tries: sequences of distinct providers
  Catalog,         \* [{"github"} \cup Hosted -> SUBSET (platform \X size)]: what each sells (R3)
  PublicCatalog,   \* what a provider sells to public repos instead, for those in its DOMAIN (R3)
  SkipsPublic,     \* hosted providers that never run public repos (R8)
  SkipsPersonal,   \* hosted providers that only run organizations' repos (R8)
  Machines,
  Places,          \* [Machines -> SUBSET [os, arch, cpus]]: the machine and its VM; cpus 0 is unknown
  Slots,           \* [Machines -> Nat]
  Sharing,         \* [Machines -> {"anyone", "only_me"}]
  Owner,           \* [Machines -> Users]
  Users,
  Workspaces,
  Jobs,
  JobWorkspace,    \* [Jobs -> Workspaces]: whose Router picks the job
  JobChoices,      \* [Jobs -> SUBSET job records]: the shapes and repos the checker tries
  StatusChoices,   \* [Machines -> SUBSET {"online", "offline", "paused"}]: at the start
  BusyChoices,     \* [Machines -> SUBSET Nat]: jobs from outside the model running at the start
  Conditions,      \* the conditions a hosted provider can be in at a pick
  EnvMoves,        \* machines go offline, come back, pause and unpause while jobs are picked
  LateStart,       \* a job can still start on its machine after its hold lapsed
  Mutation         \* "none", or the rule a broken configuration changes (see runner-pick.md)

Providers == {"machine", "github"} \cup Hosted
Priced == {"github"} \cup Hosted
None == "none"

\* A job record. cpus 0 means the relay leaves `cpus` out; os and arch may be "none".
JobRecords == [os : {"none", "linux", "macos", "windows"},
               arch : {"none", "x64", "arm64"},
               cpus : Nat,
               private : BOOLEAN,
               personal : BOOLEAN,
               started : Users,      \* who started the run
               triggered : Users,    \* who started this attempt
               rerun : BOOLEAN]

AllPlaces == UNION {Places[m] : m \in Machines}
NoPlace == [os |-> None, arch |-> None, cpus |-> 0]

VARIABLES
  order,     \* the workspace's runner order (the same for every workspace)
  job,       \* [Jobs -> JobRecords], fixed from the start
  pc,        \* where each job's pick is: "queued", "walk", "hold" or "answered"
  idx,       \* the step of the order the walk is on
  verdicts,  \* the verdict of each step walked so far, in order
  cond,      \* each hosted provider's condition, read when the walk reaches its step
  tried,     \* machines that refused the job's hold in this pick
  outcome,   \* how the job was answered
  status,    \* each machine: "online", "offline" or "paused"
  holds,     \* the jobs holding a slot on each machine (MachineLink)
  running,   \* the model's jobs running on each machine
  busy,      \* jobs from outside the model running on each machine
  life,      \* a machine-routed job: "none", "held", "running", "done" or "lapsed"
  line       \* each workspace Router's waiting line, longest waiting first

vars == <<order, job, pc, idx, verdicts, cond, tried, outcome, status, holds, running, busy,
          life, line>>

Outcomes == [kind : {"none", "hosted", "machine", "waiting", "failed", "gaveup"},
             p : Providers \cup {None},
             size : Nat,
             m : Machines \cup {None},
             place : AllPlaces \cup {NoPlace}]
NoOutcome == [kind |-> "none", p |-> None, size |-> 0, m |-> None, place |-> NoPlace]

-----------------------------------------------------------------------------
(* Helpers *)

Min(S) == CHOOSE s \in S : \A t \in S : s <= t
Max(S) == CHOOSE s \in S : \A t \in S : s >= t
Range(s) == {s[i] : i \in DOMAIN s}
IndexOf(s, x) == CHOOSE i \in DOMAIN s : s[i] = x
Remove(s, x) == SelectSeq(s, LAMBDA y : y # x)

-----------------------------------------------------------------------------
(* Definitions (R1-R5) *)

\* R1. The vCPUs the job wants.
Want(j) == IF job[j].cpus = 0 THEN 2 ELSE job[j].cpus

\* R2. The job's platform. An unset os means Linux. (shapePlatform)
Platform(j) ==
  LET os == job[j].os
      arch == job[j].arch
  IN IF os = "macos" THEN (IF arch = "x64" THEN "macos-intel" ELSE "macos")
     ELSE IF os = "windows" THEN (IF arch = "arm64" THEN "windows-arm" ELSE "windows")
     ELSE IF arch = "arm64" THEN "arm" ELSE "linux"

\* R3. The sizes provider p sells on the job's platform that are big enough, and the one it picks:
\* the smallest, or 0 when there is none. GitHub sells public repos bigger runners. (labelForShape)
CatalogFor(p, j) ==
  IF ~job[j].private /\ p \in DOMAIN PublicCatalog THEN PublicCatalog[p] ELSE Catalog[p]
BigEnough(p, j) == {pair[2] : pair \in {q \in CatalogFor(p, j) : q[1] = Platform(j) /\ q[2] >= Want(j)}}
RunnerSize(p, j) ==
  IF BigEnough(p, j) = {} THEN 0
  ELSE IF Mutation = "largest" THEN Max(BigEnough(p, j))
  ELSE Min(BigEnough(p, j))

\* R4. A machine place fits the job; a machine fits when one of its places does. (fits)
JobOs(j) == IF job[j].os = "none" THEN "linux" ELSE job[j].os
PlaceFits(pl, j) ==
  /\ pl.os = JobOs(j)
  /\ job[j].arch = "none" \/ pl.arch = job[j].arch
  /\ \/ Mutation = "ignore_cpus"
     \/ job[j].cpus = 0
     \/ pl.cpus = 0
     \/ pl.cpus >= job[j].cpus
FitPlaces(m, j) == {pl \in Places[m] : PlaceFits(pl, j)}
Fits(m, j) == FitPlaces(m, j) # {}

\* R5. A machine's sharing admits the job. (admits)
Admits(m, j) ==
  \/ Sharing[m] = "anyone"
  \/ /\ Owner[m] = job[j].started
     /\ job[j].rerun \/ job[j].triggered = Owner[m]

\* The machines that could take the job right now.
Candidates(j) == {m \in Machines : status[m] = "online" /\ Fits(m, j) /\ Admits(m, j)}

\* A machine's slots in use: holds, the model's running jobs and jobs from outside the model.
Used(m) == Cardinality(holds[m]) + Cardinality(running[m]) + busy[m]
Free(m) == Used(m) < Slots[m]

-----------------------------------------------------------------------------
(* Each step's verdict (R6-R8) *)

\* R6, checks 1-4 and 7: the machine step's Hard verdict before it tries to hold, or None.
MachineHard(j) ==
  LET fitting == {m \in Machines : Fits(m, j)}
      admitting == {m \in fitting : Admits(m, j)}
  IN IF ~job[j].private /\ Mutation # "no_public_check" THEN "public_repo"
     ELSE IF fitting = {} THEN "no_machine"
     ELSE IF admitting = {} THEN "machine_not_shared"
     ELSE IF \A m \in admitting : status[m] = "paused" THEN "machine_paused"
     ELSE IF Candidates(j) = {} THEN "no_machine"
     ELSE None

\* R7 and R8, the checks that don't need the provider's condition.
StaticHard(p, j) ==
  \/ p \in SkipsPublic /\ ~job[j].private
  \/ p \in SkipsPersonal /\ job[j].personal
  \/ RunnerSize(p, j) = 0

\* The conditions a provider can be in. GitHub is never Missed or Unhealthy (R7).
CondsFor(p) == IF p = "github" THEN Conditions \cap {"Ok", "Blocked"} ELSE Conditions

\* R7 and R8: a GitHub or hosted step's verdict, once its condition is read.
Verdict(p, j) ==
  IF StaticHard(p, j) THEN "Hard"
  ELSE CASE cond[j][p] = "unread" -> "unread"
         [] cond[j][p] = "Blocked" -> "Hard"
         [] cond[j][p] = "Missed" -> "Missed"
         [] cond[j][p] = "Unhealthy" -> "Unhealthy"
         [] OTHER -> "Fits"

-----------------------------------------------------------------------------
(* Actions *)

Init ==
  /\ order \in OrderChoices
  /\ job \in {f \in [Jobs -> UNION {JobChoices[j] : j \in Jobs}] : \A j \in Jobs : f[j] \in JobChoices[j]}
  /\ pc = [j \in Jobs |-> "queued"]
  /\ idx = [j \in Jobs |-> 1]
  /\ verdicts = [j \in Jobs |-> <<>>]
  /\ cond = [j \in Jobs |-> [p \in Priced |-> "unread"]]
  /\ tried = [j \in Jobs |-> {}]
  /\ outcome = [j \in Jobs |-> NoOutcome]
  /\ status \in {f \in [Machines -> {"online", "offline", "paused"}] :
                   \A m \in Machines : f[m] \in StatusChoices[m]}
  /\ holds = [m \in Machines |-> {}]
  /\ running = [m \in Machines |-> {}]
  /\ busy \in {f \in [Machines -> UNION {BusyChoices[m] : m \in Machines}] :
                 \A m \in Machines : f[m] \in BusyChoices[m]}
  /\ life = [j \in Jobs |-> "none"]
  /\ line = [w \in Workspaces |-> <<>>]

Answer(j, o) ==
  /\ outcome' = [outcome EXCEPT ![j] = o]
  /\ pc' = [pc EXCEPT ![j] = "answered"]

NextStep(j, v) ==
  /\ verdicts' = [verdicts EXCEPT ![j] = Append(@, [p |-> order[idx[j]], v |-> v])]
  /\ idx' = [idx EXCEPT ![j] = @ + 1]

\* The queued webhook reaches the job's Router and the pick starts. (Router.pick)
StartPick(j) ==
  /\ pc[j] = "queued"
  /\ pc' = [pc EXCEPT ![j] = "walk"]
  /\ UNCHANGED <<order, job, idx, verdicts, cond, tried, outcome, status, holds, running, busy,
                 life, line>>

\* R6-R9: the walk reaches a step. A GitHub or hosted step answers when it fits (R9); the machine
\* step goes on to hold a machine unless it is Hard. (decideRoute)
Walk(j) ==
  /\ pc[j] = "walk"
  /\ idx[j] <= Len(order)
  /\ LET p == order[idx[j]] IN
       IF p = "machine" THEN
         IF MachineHard(j) # None
         THEN /\ NextStep(j, "Hard")
              /\ UNCHANGED <<pc, cond, tried, outcome>>
         ELSE /\ pc' = [pc EXCEPT ![j] = "hold"]
              /\ tried' = [tried EXCEPT ![j] = {}]
              /\ UNCHANGED <<idx, verdicts, cond, outcome>>
       ELSE IF StaticHard(p, j) THEN
         /\ NextStep(j, "Hard")
         /\ UNCHANGED <<pc, cond, tried, outcome>>
       ELSE \E c \in CondsFor(p) :
         /\ cond' = [cond EXCEPT ![j][p] = c]
         /\ LET v == CASE c = "Blocked" -> "Hard"
                       [] c = "Missed" -> "Missed"
                       [] c = "Unhealthy" -> "Unhealthy"
                       [] OTHER -> "Fits"
            IN IF v = "Fits"
               THEN /\ Answer(j, [kind |-> "hosted", p |-> p, size |-> RunnerSize(p, j),
                                  m |-> None, place |-> NoPlace])
                    /\ UNCHANGED <<idx, verdicts, tried>>
               ELSE /\ NextStep(j, v)
                    /\ UNCHANGED <<pc, tried, outcome>>
  /\ UNCHANGED <<order, job, status, holds, running, busy, life, line>>

\* R14 and R15: the pick asks a machine it chose from its own, possibly stale, view to take a hold.
\* The machine checks its live slots and takes the hold in one step. Choosing any untried
\* candidate covers every stale view. (chooseAndHold, takeHold)
TryHold(j, m) ==
  /\ pc[j] = "hold"
  /\ m \in Candidates(j) \ tried[j]
  /\ IF Free(m) \/ Mutation = "hold_no_check"
     THEN \E pl \in FitPlaces(m, j) :
            /\ holds' = [holds EXCEPT ![m] = @ \cup {j}]
            /\ life' = [life EXCEPT ![j] = "held"]
            /\ Answer(j, [kind |-> "machine", p |-> "machine", size |-> 0, m |-> m, place |-> pl])
            /\ UNCHANGED tried
     ELSE /\ tried' = [tried EXCEPT ![j] = @ \cup {m}]
          /\ UNCHANGED <<holds, life, pc, outcome>>
  /\ UNCHANGED <<order, job, idx, verdicts, cond, status, running, busy, line>>

\* R6, check 6: every candidate refused the hold, so the machine step is Full.
NoneFree(j) ==
  /\ pc[j] = "hold"
  /\ Candidates(j) \subseteq tried[j]
  /\ pc' = [pc EXCEPT ![j] = "walk"]
  /\ NextStep(j, IF Candidates(j) = {} THEN "Hard" ELSE "Full")
  /\ UNCHANGED <<order, job, cond, tried, outcome, status, holds, running, busy, life, line>>

\* R10-R13: no step fit. A soft step takes the job, then waiting for a machine, then failing.
Decide(j) ==
  /\ pc[j] = "walk"
  /\ idx[j] > Len(order)
  /\ LET vs == verdicts[j]
         unhealthy == {i \in DOMAIN vs : vs[i].v = "Unhealthy"}
         missed == {i \in DOMAIN vs : vs[i].v = "Missed"}
         full == \E i \in DOMAIN vs : vs[i].v = "Full"
         soft == IF Mutation = "soft_first_any"
                 THEN (IF unhealthy \cup missed = {} THEN 0 ELSE Min(unhealthy \cup missed))
                 ELSE IF unhealthy # {} THEN Min(unhealthy)
                 ELSE IF missed # {} THEN Min(missed)
                 ELSE 0
         wait == /\ Answer(j, [NoOutcome EXCEPT !.kind = "waiting"])
                 /\ line' = [line EXCEPT ![JobWorkspace[j]] = Append(@, j)]
     IN IF Mutation = "wait_before_soft" /\ full THEN wait
        ELSE IF soft # 0
        THEN /\ Answer(j, [kind |-> "hosted", p |-> vs[soft].p, size |-> RunnerSize(vs[soft].p, j),
                           m |-> None, place |-> NoPlace])
             /\ UNCHANGED line
        ELSE IF full THEN wait
        ELSE /\ Answer(j, [NoOutcome EXCEPT !.kind = "failed"])
             /\ UNCHANGED line
  /\ UNCHANGED <<order, job, idx, verdicts, cond, tried, status, holds, running, busy, life>>

\* R16 and R17: the Router drains its line. The longest-waiting job that has a free candidate
\* takes it; jobs ahead of it had none. (Router.drain)
Drain(w, m) ==
  /\ Mutation # "no_drain"
  /\ \E i \in DOMAIN line[w] :
       LET j == line[w][i] IN
       /\ m \in Candidates(j)
       /\ Free(m) \/ Mutation = "hold_no_check"
       /\ \A k \in 1..(i - 1) : \A n \in Candidates(line[w][k]) : ~Free(n)
       /\ \E pl \in FitPlaces(m, j) :
            outcome' = [outcome EXCEPT ![j] = [kind |-> "machine", p |-> "machine", size |-> 0,
                                               m |-> m, place |-> pl]]
       /\ holds' = [holds EXCEPT ![m] = @ \cup {j}]
       /\ life' = [life EXCEPT ![j] = "held"]
       /\ line' = [line EXCEPT ![w] = Remove(@, j)]
  /\ UNCHANGED <<order, job, pc, idx, verdicts, cond, tried, status, running, busy>>

\* R18: a waiting job no machine can take any more ends with no_machine. (Router.noMachine)
GiveUp(w, j) ==
  /\ j \in Range(line[w])
  /\ Candidates(j) = {}
  /\ outcome' = [outcome EXCEPT ![j].kind = "gaveup"]
  /\ line' = [line EXCEPT ![w] = Remove(@, j)]
  /\ UNCHANGED <<order, job, pc, idx, verdicts, cond, tried, status, holds, running, busy, life>>

\* R19: the job starts on its machine, and its hold becomes a running job.
Start(j) ==
  /\ life[j] = "held"
  /\ LET m == outcome[j].m IN
       /\ holds' = [holds EXCEPT ![m] = @ \ {j}]
       /\ running' = [running EXCEPT ![m] = @ \cup {j}]
  /\ life' = [life EXCEPT ![j] = "running"]
  /\ UNCHANGED <<order, job, pc, idx, verdicts, cond, tried, outcome, status, busy, line>>

\* R19: the hold lapses before the job starts (ROUTE_HOLD_MS).
Lapse(j) ==
  /\ life[j] = "held"
  /\ holds' = [holds EXCEPT ![outcome[j].m] = @ \ {j}]
  /\ life' = [life EXCEPT ![j] = "lapsed"]
  /\ UNCHANGED <<order, job, pc, idx, verdicts, cond, tried, outcome, status, running, busy, line>>

\* Only with LateStart: the job's queued webhook comes after its hold lapsed, and it still runs.
StartLate(j) ==
  /\ LateStart
  /\ life[j] = "lapsed"
  /\ running' = [running EXCEPT ![outcome[j].m] = @ \cup {j}]
  /\ life' = [life EXCEPT ![j] = "running"]
  /\ UNCHANGED <<order, job, pc, idx, verdicts, cond, tried, outcome, status, holds, busy, line>>

Finish(j) ==
  /\ life[j] = "running"
  /\ running' = [running EXCEPT ![outcome[j].m] = @ \ {j}]
  /\ life' = [life EXCEPT ![j] = "done"]
  /\ UNCHANGED <<order, job, pc, idx, verdicts, cond, tried, outcome, status, holds, busy, line>>

\* A job from outside the model finishes on a machine.
OtherFinishes(m) ==
  /\ busy[m] > 0
  /\ busy' = [busy EXCEPT ![m] = @ - 1]
  /\ UNCHANGED <<order, job, pc, idx, verdicts, cond, tried, outcome, status, holds, running,
                 life, line>>

\* A machine goes offline, comes back, is paused or unpaused.
SetStatus(m, s) ==
  /\ EnvMoves
  /\ status[m] # s
  /\ status' = [status EXCEPT ![m] = s]
  /\ UNCHANGED <<order, job, pc, idx, verdicts, cond, tried, outcome, holds, running, busy,
                 life, line>>

Next ==
  \/ \E j \in Jobs : StartPick(j) \/ Walk(j) \/ NoneFree(j) \/ Decide(j)
  \/ \E j \in Jobs, m \in Machines : TryHold(j, m)
  \/ \E w \in Workspaces, m \in Machines : Drain(w, m)
  \/ \E w \in Workspaces, j \in Jobs : GiveUp(w, j)
  \/ \E j \in Jobs : Start(j) \/ Lapse(j) \/ StartLate(j) \/ Finish(j)
  \/ \E m \in Machines : OtherFinishes(m)
  \/ \E m \in Machines, s \in {"online", "offline", "paused"} : SetStatus(m, s)

\* One step of a job's pick. A pick is one short call in the code, so it is fair as a whole: while
\* machines come and go, trying a hold and finding none free take turns being possible.
PickStep(j) ==
  \/ StartPick(j) \/ Walk(j) \/ NoneFree(j) \/ Decide(j)
  \/ \E m \in Machines : TryHold(j, m)

\* Picks run to an answer, jobs start and finish, and a Router keeps draining its line while a
\* machine keeps coming back with a free slot (strong fairness, P14). Holds are left to lapse or
\* not, with no fairness.
Fairness ==
  /\ \A j \in Jobs : WF_vars(PickStep(j))
  /\ \A j \in Jobs : WF_vars(Start(j)) /\ WF_vars(Finish(j)) /\ WF_vars(StartLate(j))
  /\ \A m \in Machines : WF_vars(OtherFinishes(m))
  /\ \A w \in Workspaces, m \in Machines : SF_vars(Drain(w, m))
  /\ \A w \in Workspaces, j \in Jobs : SF_vars(GiveUp(w, j))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties (P1-P15) *)

TypeOK ==
  /\ order \in OrderChoices
  /\ job \in [Jobs -> JobRecords]
  /\ pc \in [Jobs -> {"queued", "walk", "hold", "answered"}]
  /\ outcome \in [Jobs -> Outcomes]
  /\ status \in [Machines -> {"online", "offline", "paused"}]
  /\ holds \in [Machines -> SUBSET Jobs]
  /\ running \in [Machines -> SUBSET Jobs]
  /\ life \in [Jobs -> {"none", "held", "running", "done", "lapsed"}]
  /\ \A w \in Workspaces : Range(line[w]) \subseteq Jobs

Hosted_(j) == outcome[j].kind = "hosted"
OnMachine(j) == outcome[j].kind = "machine"
Routed(j) == Hosted_(j) \/ OnMachine(j)

\* P1. A hosted runner is on the job's platform; a machine place has its os, and its arch if set.
RightPlatform ==
  \A j \in Jobs :
    /\ Hosted_(j) => <<Platform(j), outcome[j].size>> \in CatalogFor(outcome[j].p, j)
    /\ OnMachine(j) =>
         /\ outcome[j].place.os = JobOs(j)
         /\ job[j].arch = "none" \/ outcome[j].place.arch = job[j].arch

\* P2. A hosted runner is the smallest its provider sells on the platform that is at least `want`.
SmallestThatFits ==
  \A j \in Jobs : Hosted_(j) =>
    \A q \in CatalogFor(outcome[j].p, j) :
      q[1] = Platform(j) /\ q[2] >= Want(j) => outcome[j].size <= q[2]

\* P3. A machine place has at least `cpus` CPUs, or an unknown count.
EnoughCpus ==
  \A j \in Jobs : OnMachine(j) =>
    job[j].cpus = 0 \/ outcome[j].place.cpus = 0 \/ outcome[j].place.cpus >= job[j].cpus

\* P4. A hosted runner is never smaller than `want`.
NeverTooSmall ==
  \A j \in Jobs : Hosted_(j) => outcome[j].size >= Want(j)

\* P5. The job only goes to a provider in the order.
OnlyInOrder ==
  \A j \in Jobs : Routed(j) => outcome[j].p \in Range(order)

\* P6. When a job goes to a step that fits, no earlier GitHub or hosted step fit, and an earlier
\* machine step had no machine to hold.
FirstFit ==
  \A j \in Jobs :
    (Routed(j) /\ (OnMachine(j) \/ Verdict(outcome[j].p, j) = "Fits")) =>
      \A k \in 1..(IndexOf(order, outcome[j].p) - 1) :
        IF order[k] = "machine"
        THEN \E i \in DOMAIN verdicts[j] : verdicts[j][i].p = "machine"
        ELSE Verdict(order[k], j) # "Fits"

\* P7. The job never goes to a step whose verdict was Hard.
HardIsFinal ==
  \A j \in Jobs :
    /\ Hosted_(j) => Verdict(outcome[j].p, j) # "Hard"
    /\ OnMachine(j) => job[j].private /\ Fits(outcome[j].m, j) /\ Admits(outcome[j].m, j)

\* P8. A soft step takes the job only when nothing fit: the first Unhealthy step, or with none the
\* first Missed one. A job waits for a machine only when no step was soft (R13).
FirstOf(j, v) == {k \in DOMAIN order : order[k] # "machine" /\ Verdict(order[k], j) = v}
SoftOnlyAsLastResort ==
  \A j \in Jobs :
    /\ (Hosted_(j) /\ Verdict(outcome[j].p, j) \in {"Missed", "Unhealthy"}) =>
         /\ \A k \in DOMAIN order : order[k] # "machine" => Verdict(order[k], j) # "Fits"
         /\ IF FirstOf(j, "Unhealthy") # {}
            THEN order[Min(FirstOf(j, "Unhealthy"))] = outcome[j].p
            ELSE order[Min(FirstOf(j, "Missed"))] = outcome[j].p
    /\ outcome[j].kind = "waiting" =>
         \A k \in DOMAIN order :
           order[k] # "machine" => Verdict(order[k], j) \notin {"Fits", "Missed", "Unhealthy"}

\* P9. The relay fails only when every step was Hard.
FailOnlyWhenNothing ==
  \A j \in Jobs : outcome[j].kind = "failed" =>
    \A i \in DOMAIN verdicts[j] : verdicts[j][i].v = "Hard"

\* P10. A public repo's job never holds or waits for a machine.
PublicNeverOnMachines ==
  \A j \in Jobs : ~job[j].private =>
    /\ outcome[j].kind \notin {"machine", "waiting", "gaveup"}
    /\ \A m \in Machines : j \notin holds[m] \cup running[m]

\* P11. A machine only gets jobs it admits.
SharingRespected ==
  \A j \in Jobs : OnMachine(j) => Admits(outcome[j].m, j)

\* P12. A machine's holds and running jobs never exceed its slots.
NoOverbooking ==
  \A m \in Machines : Used(m) <= Slots[m]

\* P13. A job is answered once: an answer never changes, except a waiting job that a machine
\* takes or that gives up.
OneAnswer ==
  [][\A j \in Jobs :
       outcome[j].kind # "none" =>
         \/ outcome'[j] = outcome[j]
         \/ outcome[j].kind = "waiting" /\ outcome'[j].kind \in {"machine", "gaveup"}]_vars

\* Every job is answered.
EveryJobAnswered ==
  \A j \in Jobs : <>(outcome[j].kind # "none")

\* P14. A waiting job is eventually routed or ends.
WaitersLeaveTheLine ==
  \A j \in Jobs : outcome[j].kind = "waiting" ~> outcome[j].kind \in {"machine", "gaveup"}

\* P15. A job leaves the line for a machine only when no job ahead of it in the same line wants
\* the same machines.
SameWants(j, k) ==
  {m \in Machines : Fits(m, j) /\ Admits(m, j)} = {m \in Machines : Fits(m, k) /\ Admits(m, k)}
FirstInLine ==
  [][\A w \in Workspaces : \A i \in DOMAIN line[w] :
       LET j == line[w][i] IN
       outcome'[j].kind = "machine" =>
         \A k \in 1..(i - 1) : ~SameWants(j, line[w][k]) \/ line[w][k] \notin Range(line'[w])]_vars

=============================================================================
