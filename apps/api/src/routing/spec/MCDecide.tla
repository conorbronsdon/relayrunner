------------------------------ MODULE MCDecide ------------------------------
(* One job, every shape, repo, starter, order and machine state: checks the decision (P1-P11). *)
EXTENDS RunnerPick

MCHosted == {"hostA", "hostB"}
MCOrderChoices == {<<"machine", "hostA", "github", "hostB">>,
                   <<"hostB", "github", "machine", "hostA">>}
MCCatalog == [p \in {"github"} \cup MCHosted |->
  CASE p = "github" -> {<<"linux", 2>>, <<"linux", 4>>, <<"arm", 2>>, <<"macos", 4>>}
    [] p = "hostA" -> {<<"linux", 2>>, <<"linux", 4>>, <<"linux", 8>>, <<"arm", 4>>}
    [] p = "hostB" -> {<<"linux", 4>>, <<"linux", 8>>, <<"macos", 8>>}]
\* No provider sells public repos anything different here.
MCPublicCatalog == [p \in {} |-> {}]
MCMachines == {"m1", "m2"}
\* m1: a Mac with a Linux VM of unknown size. m2: a 2-CPU Linux box with two slots.
MCPlaces == [m \in MCMachines |->
  IF m = "m1" THEN {[os |-> "macos", arch |-> "arm64", cpus |-> 8],
                    [os |-> "linux", arch |-> "arm64", cpus |-> 0]}
  ELSE {[os |-> "linux", arch |-> "x64", cpus |-> 2]}]
MCSlots == [m \in MCMachines |-> IF m = "m1" THEN 1 ELSE 2]
MCSharing == [m \in MCMachines |-> IF m = "m1" THEN "only_me" ELSE "anyone"]
MCOwner == [m \in MCMachines |-> IF m = "m1" THEN "u1" ELSE "u2"]
MCUsers == {"u1", "u2"}
MCJobs == {"j1"}
MCJobWorkspace == [j \in MCJobs |-> "w1"]
MCJobChoices == [j \in MCJobs |->
  [os : {"none", "linux", "macos"}, arch : {"none", "x64", "arm64"}, cpus : {0, 2, 4, 8},
   private : BOOLEAN, personal : BOOLEAN, started : MCUsers, triggered : MCUsers,
   rerun : BOOLEAN]]
MCStatusChoices == [m \in MCMachines |-> {"online", "offline", "paused"}]
MCBusyChoices == [m \in MCMachines |-> 0..MCSlots[m]]
=============================================================================
