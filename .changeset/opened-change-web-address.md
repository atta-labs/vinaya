---
"@attalabs/vinaya-log-sdk": minor
"@attalabs/vinaya": patch
---

A pull request's opened record carries its web address. `log.change.opened` accepts an optional `link` and writes it as `vinaya.change.link` on `vinaya.change.opened`; a call with no `link` writes the event as before. The dev-review loop's `pr_opened` event takes an optional `url`, which converts to `vinaya.change.link`, and the loop passes the address `gh pr create` printed when it opened the pull request.
