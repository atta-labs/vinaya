# @attalabs/process-vinaya

## 0.1.0

### Minor Changes

- 823d25b: One read-only agent can now investigate a finding of the Log runs: it searches a copy of the code and the records of the newest runs behind the finding, and its proposal of one change is stored on the machine only when every citation it makes exists. A proposal takes a decision, accepted or dismissed, with a name and a reason.
- 56152e7: Every review finding names its category from its reviewer's closed list, and the category reaches the round's `verdicts_read` loop event; a stored result without one is read as `unknown`.

### Patch Changes

- d1bd412: Each Developer tool call the Engine observes now writes one `tool_judged` event naming the round, the tool and the checks that judged the call, with the refusing check and its reason for a refused call. Each Developer tool declares its ordered gates beside its definition, and a failed event write is narrated without changing the call's result or the refusal ledger.
- 97d7065: A live run now records, through the run's Log handle, each pause's cause, each ruling's kind, each review finding's category and each judged Developer tool call; the judged tool call no longer falls to an earlier-format line that no reader of run summaries opens.
- ec16b09: Record the reported pause cause on every infrastructure pause the Engine decides, named from typed values: sign-in refused, usage limit, forge rate limit, forge timeout, red default branch, lost launch, or unknown.
- ae665ec: A commit header or pull request body refusal names its reason, from the failing header branch or body gate group, and the Developer refusal ledger stores it next to the check.
- 39fa6a6: The tranche retrospective is counted from the Log: rounds per task, pauses, resumes by ruling kind, refusal rate per check, checks not passed, elapsed time and coverage come from run summaries, each reading unknown with its reason when no Log is readable. `archive tranche <slug> --print` prints the section without writing to the forge.
- 75606a5: A ruling resume records the ruling's kind on the run's `resumed` loop event, read from the controller's own pause record, resolution and ruling comment.
- 1fc79d3: Move the read-only agent session and the staging of a read-only copy of one commit into a shared module, so plan review and any other caller start the same fresh session. The staging takes optional extra read-only files.
- 6352d6b: The Engine no longer reaches into the original loop's entry points. `cancelPausedTask` is the one function that cancels a paused task, in place of `cancelDevReviewLoop`; `task_cancel` calls it, and its refusals start `task_cancel:` instead of naming the removed `--cancel` command. The operations a live Developer turn reads are the Engine's own set, `engineDeveloperOperations`, each the same function as before, and the forge gates' poll limits and the pull request body check come from the modules that define them.
- 72bdbb4: Move the Engine's driver modules into one folder, `loops/dev-review/driver`, and their tests into `tests/driver`. The Issue write gate recognises a new file in either folder as a loop file, and the loop's documents name the new paths.
