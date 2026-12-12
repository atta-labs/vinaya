---
'@attalabs/vinaya': patch
---

Stop the self-hosted pre-push hook before Vinaya checks on a tag-only push of commits already reached by the remote default branch, so findings already on that branch cannot block release tags.
