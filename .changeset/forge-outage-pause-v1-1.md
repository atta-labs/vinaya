---
"@attalabs/vinaya": patch
---

Stop a code host outage from counting as a Developer refusal or from leaving a pause no ruling can resume: a refusal caused only by the code host not answering waits for it, and the run then pauses by itself, waits five minutes and continues with no ruling. A pause raised during an outage that asks for a ruling gets its escalation record from the watching run once the host answers, and a ruling posted after the pause resumes it, also when it was posted before that record existed.
