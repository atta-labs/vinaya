---
"@attalabs/vinaya": patch
---

A rate-limit wait now reads its task branch's pull request through the REST pull request list when the GraphQL read is refused on the rate limit, so a merge or a close during the wait ends it.
