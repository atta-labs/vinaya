---
"@attalabs/vinaya": patch
---

The task tools server answers each call on the checkout's current source once that source has moved: when the checkout's revision differs from the one the server started on, it answers the call from a fresh server process of the same checkout and seat, and returns an error naming both revisions and saying to restart the tool server when that process gives no answer.
