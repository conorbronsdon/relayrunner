---
"relayrunner": minor
---

`relayrunner order set` and `order reset` take `--json` with `--yes`: they save without a prompt and print only the order the API saved, as JSON in the same shape `order --json` reads.
