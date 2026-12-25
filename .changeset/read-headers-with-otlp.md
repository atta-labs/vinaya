---
"@attalabs/vinaya": patch
"@attalabs/vinaya-log-sdk": patch
---

You can now set `logs.readHeaders` with `logs.otlp` alone, without the older `logs.url`. The read credential is only ever sent to an address that the same configuration names.

`vinaya findings` now lists a run as severe when the security reviewer raised a blocking finding in any of its rounds.
