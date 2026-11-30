# Brief coverage

| Brief item                                                   | In model              | Where                        |
| ------------------------------------------------------------ | --------------------- | ---------------------------- |
| drain lists once and works on copies (router.ts:484)         | yes                   | `List`, `snap`               |
| status RPCs open the gate (router.ts:967)                    | yes                   | `Ask`, `asked`               |
| reserve under lock, re-reads wait:<id> (router.ts:1015-1102) | yes                   | `Reserve`, `~wait` branch    |
| null pick read as none=true (router.ts:504, routing.ts:503)  | yes                   | `Reserve` sets `none`        |
| fullMachines when all busy (router.ts:1080-1085)             | yes                   | `Reserve` else branch        |
| handOff calls MachineLink.run (router.ts:545)                | yes                   | `HandOff`, `sent`            |
| noMachine first-mark put (router.ts:623-626)                 | yes                   | `NoMachine`                  |
| noMachine clearing put (router.ts:619-621)                   | yes                   | `NoMachine`                  |
| noMachine give-up, locked re-read (router.ts:627-638)        | yes, timer abstracted | `NoMachine`                  |
| handOff offline -> backInLine (router.ts:563)                | no                    | assumed `run` answers "sent" |
| heldSlots counting other routes                              | partly                | `route # m` only (one job)   |
| tellWaiting (Scenario 2)                                     | no                    | code review only             |
| re-runs, requeueSent                                         | no                    | excluded in brief 3.2        |
