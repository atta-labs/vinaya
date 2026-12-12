---
"@attalabs/vinaya": patch
---

On the Engine (flow v2), the round's remaining forge reads — the open pull request, the CI conclusion, the mergeability, the failing check runs, the failed workflow run ids, the default branch's name, the branch's head on the remote, the pull request view, and the required-CI workflow-runs and jobs reads — now retry a connection failure on the same bounded backoff as the other round reads (15, 30, 60, 60, 60, 60 seconds), under one retry owner, before the round stops. A read that failed after its bound, or that the forge refused, is never taken for a green or red check, an absent branch, an absent pull request or a code failure: the round pauses as an infrastructure stop naming the read and the bound it spent, on Claude Code and Codex. Writes, including the rerun of failed jobs, are not retried. The standalone loop's readers answer as before.
