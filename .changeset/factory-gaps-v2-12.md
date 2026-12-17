---
"@attalabs/vinaya": patch
---

The Log server sends one plain-text notice to the address in its optional `NOTIFY_URL` secret for each question to a person it newly stores, after the commit and without delaying or changing the ingest's answer; a resent question and any other event send none.
