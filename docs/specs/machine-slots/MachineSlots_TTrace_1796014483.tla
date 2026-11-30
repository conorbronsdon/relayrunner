---- MODULE MachineSlots_TTrace_1796014483 ----
EXTENDS Sequences, TLCExt, Toolbox, Naturals, TLC, MachineSlots_TEConstants, MachineSlots

_expression ==
    LET MachineSlots_TEExpression == INSTANCE MachineSlots_TEExpression
    IN MachineSlots_TEExpression!expression
----

_trace ==
    LET MachineSlots_TETrace == INSTANCE MachineSlots_TETrace
    IN MachineSlots_TETrace!trace
----

_inv ==
    ~(
        TLCGet("level") = Len(_TETrace)
        /\
        phase = ((r1 :> "running" @@ r2 :> "running" @@ r3 :> "refused"))
        /\
        toMachine = (<<>>)
        /\
        busy = ({r1, r2})
        /\
        online = (TRUE)
        /\
        holds = ({r2})
        /\
        started = ({r1})
        /\
        seenRunning = (2)
        /\
        toGateway = (<<>>)
    )
----

_init ==
    /\ toMachine = _TETrace[1].toMachine
    /\ online = _TETrace[1].online
    /\ started = _TETrace[1].started
    /\ busy = _TETrace[1].busy
    /\ seenRunning = _TETrace[1].seenRunning
    /\ phase = _TETrace[1].phase
    /\ toGateway = _TETrace[1].toGateway
    /\ holds = _TETrace[1].holds
----

_next ==
    /\ \E i,j \in DOMAIN _TETrace:
        /\ \/ /\ j = i + 1
              /\ i = TLCGet("level")
        /\ toMachine  = _TETrace[i].toMachine
        /\ toMachine' = _TETrace[j].toMachine
        /\ online  = _TETrace[i].online
        /\ online' = _TETrace[j].online
        /\ started  = _TETrace[i].started
        /\ started' = _TETrace[j].started
        /\ busy  = _TETrace[i].busy
        /\ busy' = _TETrace[j].busy
        /\ seenRunning  = _TETrace[i].seenRunning
        /\ seenRunning' = _TETrace[j].seenRunning
        /\ phase  = _TETrace[i].phase
        /\ phase' = _TETrace[j].phase
        /\ toGateway  = _TETrace[i].toGateway
        /\ toGateway' = _TETrace[j].toGateway
        /\ holds  = _TETrace[i].holds
        /\ holds' = _TETrace[j].holds

\* Uncomment the ASSUME below to write the states of the error trace
\* to the given file in Json format. Note that you can pass any tuple
\* to `JsonSerialize`. For example, a sub-sequence of _TETrace.
    \* ASSUME
    \*     LET J == INSTANCE Json
    \*         IN J!JsonSerialize("MachineSlots_TTrace_1796014483.json", _TETrace)

=============================================================================

 Note that you can extract this module `MachineSlots_TEExpression`
  to a dedicated file to reuse `expression` (the module in the 
  dedicated `MachineSlots_TEExpression.tla` file takes precedence 
  over the module `MachineSlots_TEExpression` below).

---- MODULE MachineSlots_TEExpression ----
EXTENDS Sequences, TLCExt, Toolbox, Naturals, TLC, MachineSlots_TEConstants, MachineSlots

expression == 
    [
        \* To hide variables of the `MachineSlots` spec from the error trace,
        \* remove the variables below.  The trace will be written in the order
        \* of the fields of this record.
        toMachine |-> toMachine
        ,online |-> online
        ,started |-> started
        ,busy |-> busy
        ,seenRunning |-> seenRunning
        ,phase |-> phase
        ,toGateway |-> toGateway
        ,holds |-> holds
        
        \* Put additional constant-, state-, and action-level expressions here:
        \* ,_stateNumber |-> _TEPosition
        \* ,_toMachineUnchanged |-> toMachine = toMachine'
        
        \* Format the `toMachine` variable as Json value.
        \* ,_toMachineJson |->
        \*     LET J == INSTANCE Json
        \*     IN J!ToJson(toMachine)
        
        \* Lastly, you may build expressions over arbitrary sets of states by
        \* leveraging the _TETrace operator.  For example, this is how to
        \* count the number of times a spec variable changed up to the current
        \* state in the trace.
        \* ,_toMachineModCount |->
        \*     LET F[s \in DOMAIN _TETrace] ==
        \*         IF s = 1 THEN 0
        \*         ELSE IF _TETrace[s].toMachine # _TETrace[s-1].toMachine
        \*             THEN 1 + F[s-1] ELSE F[s-1]
        \*     IN F[_TEPosition - 1]
    ]

=============================================================================



Parsing and semantic processing can take forever if the trace below is long.
 In this case, it is advised to uncomment the module below to deserialize the
 trace from a generated binary file.

\*
\*---- MODULE MachineSlots_TETrace ----
\*EXTENDS IOUtils, TLC, MachineSlots_TEConstants, MachineSlots
\*
\*trace == IODeserialize("MachineSlots_TTrace_1796014483.bin", TRUE)
\*
\*=============================================================================
\*

---- MODULE MachineSlots_TETrace ----
EXTENDS TLC, MachineSlots_TEConstants, MachineSlots

trace == 
    <<
    ([phase |-> (r1 :> "new" @@ r2 :> "new" @@ r3 :> "new"),toMachine |-> <<>>,busy |-> {},online |-> TRUE,holds |-> {},started |-> {},seenRunning |-> 0,toGateway |-> <<>>]),
    ([phase |-> (r1 :> "held" @@ r2 :> "new" @@ r3 :> "new"),toMachine |-> <<>>,busy |-> {},online |-> TRUE,holds |-> {r1},started |-> {},seenRunning |-> 0,toGateway |-> <<>>]),
    ([phase |-> (r1 :> "sent" @@ r2 :> "new" @@ r3 :> "new"),toMachine |-> <<[type |-> "run", route |-> r1]>>,busy |-> {},online |-> TRUE,holds |-> {r1},started |-> {},seenRunning |-> 0,toGateway |-> <<>>]),
    ([phase |-> (r1 :> "sent" @@ r2 :> "held" @@ r3 :> "new"),toMachine |-> <<[type |-> "run", route |-> r1]>>,busy |-> {},online |-> TRUE,holds |-> {r1, r2},started |-> {},seenRunning |-> 0,toGateway |-> <<>>]),
    ([phase |-> (r1 :> "sent" @@ r2 :> "sent" @@ r3 :> "new"),toMachine |-> <<[type |-> "run", route |-> r1], [type |-> "run", route |-> r2]>>,busy |-> {},online |-> TRUE,holds |-> {r1, r2},started |-> {},seenRunning |-> 0,toGateway |-> <<>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "sent" @@ r3 :> "new"),toMachine |-> <<[type |-> "run", route |-> r2]>>,busy |-> {r1},online |-> TRUE,holds |-> {r1, r2},started |-> {},seenRunning |-> 0,toGateway |-> <<[type |-> "status", running |-> 1]>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "sent" @@ r3 :> "new"),toMachine |-> <<[type |-> "run", route |-> r2]>>,busy |-> {r1},online |-> TRUE,holds |-> {r1, r2},started |-> {r1},seenRunning |-> 0,toGateway |-> <<[type |-> "status", running |-> 1], [type |-> "started", route |-> r1]>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "sent" @@ r3 :> "new"),toMachine |-> <<[type |-> "run", route |-> r2]>>,busy |-> {r1},online |-> TRUE,holds |-> {r1, r2},started |-> {r1},seenRunning |-> 1,toGateway |-> <<[type |-> "started", route |-> r1]>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "sent" @@ r3 :> "new"),toMachine |-> <<[type |-> "run", route |-> r2]>>,busy |-> {r1},online |-> TRUE,holds |-> {r2},started |-> {r1},seenRunning |-> 1,toGateway |-> <<>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "running" @@ r3 :> "new"),toMachine |-> <<>>,busy |-> {r1, r2},online |-> TRUE,holds |-> {r2},started |-> {r1},seenRunning |-> 1,toGateway |-> <<[type |-> "status", running |-> 2]>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "running" @@ r3 :> "new"),toMachine |-> <<>>,busy |-> {r1, r2},online |-> FALSE,holds |-> {r2},started |-> {r1},seenRunning |-> 1,toGateway |-> <<>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "running" @@ r3 :> "new"),toMachine |-> <<>>,busy |-> {r1, r2},online |-> TRUE,holds |-> {r2},started |-> {r1},seenRunning |-> 1,toGateway |-> <<[type |-> "hello"], [type |-> "status", running |-> 2]>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "running" @@ r3 :> "new"),toMachine |-> <<>>,busy |-> {r1, r2},online |-> TRUE,holds |-> {r2},started |-> {r1},seenRunning |-> 0,toGateway |-> <<[type |-> "status", running |-> 2]>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "running" @@ r3 :> "held"),toMachine |-> <<>>,busy |-> {r1, r2},online |-> TRUE,holds |-> {r2, r3},started |-> {r1},seenRunning |-> 0,toGateway |-> <<[type |-> "status", running |-> 2]>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "running" @@ r3 :> "sent"),toMachine |-> <<[type |-> "run", route |-> r3]>>,busy |-> {r1, r2},online |-> TRUE,holds |-> {r2, r3},started |-> {r1},seenRunning |-> 0,toGateway |-> <<[type |-> "status", running |-> 2]>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "running" @@ r3 :> "sent"),toMachine |-> <<[type |-> "run", route |-> r3]>>,busy |-> {r1, r2},online |-> TRUE,holds |-> {r2, r3},started |-> {r1},seenRunning |-> 2,toGateway |-> <<>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "running" @@ r3 :> "sent"),toMachine |-> <<>>,busy |-> {r1, r2},online |-> TRUE,holds |-> {r2, r3},started |-> {r1},seenRunning |-> 2,toGateway |-> <<[type |-> "failed", route |-> r3]>>]),
    ([phase |-> (r1 :> "running" @@ r2 :> "running" @@ r3 :> "refused"),toMachine |-> <<>>,busy |-> {r1, r2},online |-> TRUE,holds |-> {r2},started |-> {r1},seenRunning |-> 2,toGateway |-> <<>>])
    >>
----


=============================================================================

---- MODULE MachineSlots_TEConstants ----
EXTENDS MachineSlots

CONSTANTS r1, r2, r3

=============================================================================

---- CONFIG MachineSlots_TTrace_1796014483 ----
CONSTANTS
    Routes = { r1 , r2 , r3 }
    Slots = 2
    AllowReconnect = TRUE
    AllowLapse = FALSE
    HelloFix = FALSE
    r1 = r1
    r3 = r3
    r2 = r2

INVARIANT
    _inv

CHECK_DEADLOCK
    \* CHECK_DEADLOCK off because of PROPERTY or INVARIANT above.
    FALSE

INIT
    _init

NEXT
    _next

CONSTANT
    _TETrace <- _trace

ALIAS
    _expression
=============================================================================
\* Generated on Mon Nov 30 04:54:43 UTC 2026