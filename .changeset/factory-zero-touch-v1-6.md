---
"@attalabs/vinaya": patch
---

When the Developer leaves the head unchanged after a CI failure, the Engine rereads CI for the commit named in the send-back, even if the remote task branch has moved. Green continues through the normal approval and publication flow. Pending checks use the existing poll budget, and a still-red result pauses as infrastructure and names the failing checks.
