------------------------------- MODULE base -------------------------------
(***************************************************************************)
(* Router waiting line: overlapping drain() calls for ONE waiting job.     *)
(* Source: apps/api/src/durable-objects/router.ts at 70f63fc.              *)
(*                                                                         *)
(* A Durable Object runs one event at a time, but an await on D1 or on    *)
(* another object's RPC lets other events run (input gate opens). Storage *)
(* awaits keep the gate closed. blockConcurrencyWhile is exclusive. So     *)
(* drain() is split at its RPC awaits: list | status RPCs | locked reserve *)
(* | handOff RPC | noMachine write.                                        *)
(*                                                                         *)
(* Abstractions: one job (already claimed, so jobId is set); each machine *)
(* has one slot; "free" is what MachineLink would say now. The 5-minute    *)
(* give-up timer is a nondeterministic "time is up" choice.                *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Machines,   \* connected machines that fit the job
    Drains,     \* drain() calls that may overlap (alarm, claim, requeue, ...)
    LockedPut   \* TRUE = noMachine re-reads the entry under the lock before writing it

VARIABLES
    wait,       \* storage has wait:<id>                       (router.ts:476, 1101)
    mark,       \* the entry's noMachineSince is set             (router.ts:620-627)
    route,      \* machine of route:<id>, or "none"             (router.ts:1100)
    free,       \* [Machines -> BOOLEAN]: machine has a free slot (MachineLink.takeHold)
    sent,       \* machines MachineLink.run was called on for the job (router.ts:545)
    ended,      \* StrandedJob started with no_machine           (router.ts:637)
    pc,         \* [Drains -> step]
    snap,       \* [Drains -> entry as listed]: drain works on its listed copy (router.ts:484)
    asked,      \* [Drains -> SUBSET Machines]: machines whose status() said free (router.ts:967)
    none        \* [Drains -> BOOLEAN]: pick read as "no machine online" (router.ts:504)

vars == <<wait, mark, route, free, sent, ended, pc, snap, asked, none>>

Steps == {"idle", "listed", "asked", "handoff", "nomachine", "done"}

TypeOK ==
    /\ wait \in BOOLEAN /\ mark \in BOOLEAN /\ ended \in BOOLEAN
    /\ route \in Machines \cup {"none"}
    /\ free \in [Machines -> BOOLEAN]
    /\ sent \subseteq Machines
    /\ pc \in [Drains -> Steps]
    /\ snap \in [Drains -> [has : BOOLEAN, mark : BOOLEAN]]
    /\ asked \in [Drains -> SUBSET Machines]
    /\ none \in [Drains -> BOOLEAN]

Init ==
    /\ wait = TRUE                 \* the job waits for a full machine (router.ts:460-479)
    /\ mark \in BOOLEAN
    /\ route = "none"
    /\ free = [m \in Machines |-> FALSE]
    /\ sent = {}
    /\ ended = FALSE
    /\ pc = [d \in Drains |-> "idle"]
    /\ snap = [d \in Drains |-> [has |-> FALSE, mark |-> FALSE]]
    /\ asked = [d \in Drains |-> {}]
    /\ none = [d \in Drains |-> FALSE]

\* The outside world: a machine finishes a job and has a slot again.
Free(m) ==
    /\ ~free[m]
    /\ free' = [free EXCEPT ![m] = TRUE]
    /\ UNCHANGED <<wait, mark, route, sent, ended, pc, snap, asked, none>>

\* router.ts:483-485: storage.list({ prefix: WAIT_KEY }), then work on the copies.
List(d) ==
    /\ pc[d] = "idle"
    /\ snap' = [snap EXCEPT ![d] = [has |-> wait, mark |-> mark]]
    /\ pc' = [pc EXCEPT ![d] = IF wait THEN "listed" ELSE "done"]
    /\ UNCHANGED <<wait, mark, route, free, sent, ended, asked, none>>

\* router.ts:962-968: await MACHINE_LINK.status() for each machine (an RPC: the gate opens).
Ask(d) ==
    /\ pc[d] = "listed"
    /\ asked' = [asked EXCEPT ![d] = {m \in Machines : free[m]}]
    /\ pc' = [pc EXCEPT ![d] = "asked"]
    /\ UNCHANGED <<wait, mark, route, free, sent, ended, snap, none>>

\* router.ts:1015-1102: reserve() under blockConcurrencyWhile, then pickMachine's tail
\* (router.ts:973-981) and drain's reading of the pick (router.ts:503-505).
Reserve(d) ==
    /\ pc[d] = "asked"
    /\ LET \* chooseAndHold: a machine status said is free, whose MachineLink takes the hold
           \* and that this Router doesn't already hold (heldSlots, router.ts:1027)
           ok == {m \in asked[d] : free[m] /\ route # m}
       IN
       IF ~wait THEN
           \* router.ts:1025: `if (waiting && !waitingNow) return null`, then
           \* unavailableMachines() is null for online unpaused machines: none = true.
           /\ none' = [none EXCEPT ![d] = TRUE]
           /\ pc' = [pc EXCEPT ![d] = "nomachine"]
           /\ UNCHANGED <<wait, route, free>>
       ELSE IF ok # {} THEN
           \E m \in ok :
               /\ route' = m                         \* router.ts:1100 put(ROUTE_KEY)
               /\ wait' = FALSE                      \* router.ts:1101 delete(WAIT_KEY)
               /\ free' = [free EXCEPT ![m] = FALSE] \* MachineLink.reserve took the slot
               /\ pc' = [pc EXCEPT ![d] = "handoff"]
               /\ UNCHANGED none
       ELSE
           \* fullMachines(): every machine that fits is busy, so none = false.
           /\ none' = [none EXCEPT ![d] = FALSE]
           /\ pc' = [pc EXCEPT ![d] = "nomachine"]
           /\ UNCHANGED <<wait, route, free>>
    /\ UNCHANGED <<mark, sent, ended, snap, asked>>

\* router.ts:532-566: handOff reads the route and calls MachineLink.run.
HandOff(d) ==
    /\ pc[d] = "handoff"
    /\ sent' = IF route = "none" THEN sent ELSE sent \cup {route}
    /\ pc' = [pc EXCEPT ![d] = "done"]
    /\ UNCHANGED <<wait, mark, route, free, ended, snap, asked, none>>

\* router.ts:617-639: noMachine(entry, none, now) with the LISTED entry.
\* `present` is what a put would find; with LockedPut the put only happens if the entry is still there.
NoMachine(d) ==
    /\ pc[d] = "nomachine"
    /\ LET writes == ~LockedPut \/ wait IN
       IF ~none[d] THEN
           \* router.ts:619-621: clear noMachineSince with put(WAIT_KEY, {...entry})
           IF snap[d].mark /\ writes
               THEN /\ wait' = TRUE /\ mark' = FALSE /\ UNCHANGED ended
               ELSE UNCHANGED <<wait, mark, ended>>
       ELSE IF ~snap[d].mark THEN
           \* router.ts:623-626: first time with no machine: put(WAIT_KEY, {...entry, noMachineSince})
           IF writes
               THEN /\ wait' = TRUE /\ mark' = TRUE /\ UNCHANGED ended
               ELSE UNCHANGED <<wait, mark, ended>>
       ELSE
           \* router.ts:627-638: too early (no-op), or time is up: locked re-read, delete, end.
           \/ UNCHANGED <<wait, mark, ended>>
           \/ /\ wait
              /\ wait' = FALSE /\ ended' = TRUE /\ UNCHANGED mark
           \/ /\ ~wait /\ UNCHANGED <<wait, mark, ended>>
    /\ pc' = [pc EXCEPT ![d] = "done"]
    /\ UNCHANGED <<route, free, sent, snap, asked, none>>

Next ==
    \/ \E m \in Machines : Free(m)
    \/ \E d \in Drains : List(d) \/ Ask(d) \/ Reserve(d) \/ HandOff(d) \/ NoMachine(d)

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* Properties                                                              *)
(***************************************************************************)
\* The job goes to at most one machine.
OneMachine == Cardinality(sent) <= 1

\* reserve() moves the job from the line to a route in one locked step, so it is never in both.
LineOrRoute == ~(wait /\ route # "none")

\* A job sent to a machine is never ended as "no machine".
NoEndAfterSend == ~(ended /\ sent # {})
=============================================================================
