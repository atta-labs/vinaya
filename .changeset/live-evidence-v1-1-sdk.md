---
"@attalabs/vinaya-log-sdk": minor
---

`log.run.paused` takes an optional `cause` and `log.run.resumed` an optional `rulingKind`, each written only when it is one of the Log's closed lists (`vinaya.pause.cause` on the pause start record and the ended span, including a pause a later process ends; `vinaya.ruling.kind` on the ended span). Findings given to `log.review.verdicts` take an optional `category`, written as `vinaya.review.finding_categories` in finding order with `unknown` for a finding that names none. The new `log.checks.judged` writes one `vinaya.tool.judged` event with the round, the tool, the checks that judged the call and, for a refused call, the refusing check and its reason.
