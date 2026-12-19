# @attalabs/process-vinaya

## 0.1.0

### Minor Changes

- 56152e7: Every review finding names its category from its reviewer's closed list, and the category reaches the round's `verdicts_read` loop event; a stored result without one is read as `unknown`.

### Patch Changes

- ec16b09: Record the reported pause cause on every infrastructure pause the Engine decides, named from typed values: sign-in refused, usage limit, forge rate limit, forge timeout, red default branch, lost launch, or unknown.
- ae665ec: A commit header or pull request body refusal names its reason, from the failing header branch or body gate group, and the Developer refusal ledger stores it next to the check.
- 75606a5: A ruling resume records the ruling's kind on the run's `resumed` loop event, read from the controller's own pause record, resolution and ruling comment.
