----------------------------- MODULE MCLiveness -----------------------------
(* Two jobs in one workspace and one machine that comes and goes: checks that every job is   *)
(* answered and that waiting jobs leave the line (P13, P14). Small, because liveness under   *)
(* strong fairness is costly to check.                                                         *)
EXTENDS RunnerPick

MCHosted == {}
MCOrderChoices == {<<"machine", "github">>}
MCCatalog == [p \in {"github"} |-> {<<"linux", 2>>}]
\* No provider sells public repos anything different here.
MCPublicCatalog == [p \in {} |-> {}]
MCMachines == {"m1"}
MCPlaces == [m \in MCMachines |-> {[os |-> "linux", arch |-> "x64", cpus |-> 4]}]
MCSlots == [m \in MCMachines |-> 1]
MCSharing == [m \in MCMachines |-> "anyone"]
MCOwner == [m \in MCMachines |-> "u1"]
MCUsers == {"u1"}
MCJobs == {"j1", "j2"}
MCJobWorkspace == [j \in MCJobs |-> "w1"]
MCJobChoices == [j \in MCJobs |->
  {[os |-> "linux", arch |-> "none", cpus |-> 0, private |-> TRUE, personal |-> FALSE,
    started |-> "u1", triggered |-> "u1", rerun |-> FALSE]}]
MCStatusChoices == [m \in MCMachines |-> {"online"}]
MCBusyChoices == [m \in MCMachines |-> {1}]
=============================================================================
