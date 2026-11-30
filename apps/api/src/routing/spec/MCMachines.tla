----------------------------- MODULE MCMachines -----------------------------
(* Three jobs from two workspaces contend for two machines that come and go: checks holds and the *)
(* waiting line (P12-P15) alongside the decision properties.                                       *)
EXTENDS RunnerPick

MCHosted == {}
MCOrderChoices == {<<"machine", "github">>, <<"github", "machine">>}
MCCatalog == [p \in {"github"} |-> {<<"linux", 2>>, <<"linux", 4>>}]
\* No provider sells public repos anything different here.
MCPublicCatalog == [p \in {} |-> {}]
MCMachines == {"m1", "m2"}
\* m1: a 4-CPU Linux box anyone can use. m2: a 2-CPU Linux box only u2 uses.
MCPlaces == [m \in MCMachines |->
  IF m = "m1" THEN {[os |-> "linux", arch |-> "x64", cpus |-> 4]}
  ELSE {[os |-> "linux", arch |-> "x64", cpus |-> 2]}]
MCSlots == [m \in MCMachines |-> 1]
MCSharing == [m \in MCMachines |-> IF m = "m1" THEN "anyone" ELSE "only_me"]
MCOwner == [m \in MCMachines |-> IF m = "m1" THEN "u1" ELSE "u2"]
MCUsers == {"u1", "u2"}
MCWorkspaces == {"w1", "w2"}
MCJobs == {"j1", "j2", "j3"}
MCJobWorkspace == [j \in MCJobs |-> IF j = "j3" THEN "w2" ELSE "w1"]
Shape(os, cpus, user) ==
  {[os |-> os, arch |-> "none", cpus |-> cpus, private |-> TRUE, personal |-> FALSE,
    started |-> user, triggered |-> user, rerun |-> FALSE]}
\* j1 wants any Linux machine, j2 wants 4 CPUs, j3 (another workspace) any Linux machine.
MCJobChoices == [j \in MCJobs |->
  CASE j = "j1" -> Shape("linux", 0, "u2")
    [] j = "j2" -> Shape("linux", 4, "u2")
    [] j = "j3" -> Shape("none", 0, "u1")]
MCStatusChoices == [m \in MCMachines |-> {"online"}]
MCBusyChoices == [m \in MCMachines |-> {0, 1}]
=============================================================================
