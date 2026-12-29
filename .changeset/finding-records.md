---
'@attalabs/vinaya-log-sdk': minor
'@attalabs/vinaya': minor
---

The Log can record a person's judgement of a finding, a stored proposal and a decision on it, each with its texts whole: `log.finding.judged`, `log.proposal.stored` and `log.proposal.decided`. Collecting keeps each of these records once in the statistics store, apart from every run. No command writes them yet. A Log server takes them once it runs with this version's event names.
