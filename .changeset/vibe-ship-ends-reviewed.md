---
"@attalabs/vinaya": patch
---

`vinaya vibe ship --approve` now ends with a reviewed pull request. After it opens the pull request it waits for the secret scan on the head, then runs the code and security review with the agent the draft was made with and posts both verdicts when they are clean; a refused review prints its reason and the `vinaya vibe review` command that resumes it. The push and the evidence fill run where the checkout's installed dependencies resolve, the Log mark runs the repository's own Log tool, and once the Issue is published a branch that moved forward from the drafted head resumes and ships its current head.
