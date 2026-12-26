---
'@attalabs/vinaya': patch
---

With `planning.autoApprove` on, `vinaya build <document>` no longer stops because the default branch moved while the plan was reviewed. Before it publishes, it moves the checkout to the new tip by a fast-forward and checks the plan's premises there. It does so only when the checkout is on the default branch, has no uncommitted change to a tracked file other than the document and no commit of its own, and the new commits do not touch the document.
