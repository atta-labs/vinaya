# harness/kernel/gates

Gates any process can use to hold a transition. Belongs to the "Any Process, One Harness" project.

A process supplies the checks; this folder runs them and defines what a check is. Vinaya's own checks, how to add one and what this repository's hooks do are described in [the note beside the built-in checks](../../processes/vinaya-strict/checks/README.md). Every gate, and the ring it runs in, is in the [enforcement map](../../processes/vinaya-strict/doctrine/enforcement.md).

## The check contract (`checks/contract.ts`)

A check is a program described by a `CheckSpec`: a `name`, the program to `run` with its `args`, a `scope` (`diff` or `full`), and optionally `include` globs, `timeoutMs`, an `env` declaration and a few flags. A built-in check and a check a repository registers in its configuration have the same shape and are run the same way.

A check:

- exits 0 to pass and 1 to report findings;
- writes each finding as one JSON line on standard error with `emitCheckError`: `schema`, `check`, `severity` (`error` or `warning`), `message`, `agent_recovery_prompt`, and optionally `file`, `line` and `pending`;
- writes nothing else to standard error. Standard output is ignored.

## The runner (`checks/runner.ts`)

`runChecks` takes the specs and returns one outcome for each: `pass`, `fail`, `error`, `timeout` or `skipped`. It:

- skips a check the caller excluded, a check that needs a pull request on a local-only run, a `full` check when the caller asks to leave them out, and, on a diff-only run, a `diff` check whose `include` globs match no changed file;
- starts the rest together, up to the caller's `parallel` number;
- starts each program directly, in its own process group, with an environment built from a fixed baseline and the check's `env` declaration, not the caller's whole environment;
- does not start a check whose required variable is unset, and reports it as `error`;
- enforces the time limit itself, ending the whole process group;
- writes one record to the Log for each check that did not pass or skip, and one for the run. A Log that cannot be written changes no result.

The caller decides what the outcomes mean for its exit code.

## The other files in `checks/`

| File | What it does |
| --- | --- |
| `registry.ts` | Holds the built-in specs a process installs, and says which of them a run of all checks selects. |
| `resolver.ts` | Combines those specs with the configuration's `checks` entries: default, replaced or added. |
| `entry-point.ts` | Tells a program whether it was started directly. |
| `run-checks.ts` | `runCli` runs a CLI entry the caller names, under the runner's own runtime, in a given directory. `runCliChecks` runs a caller's checks program with the arguments it names and passes on exit 0. |
| `guarded-spawn.ts` | `guardedSpawnSync` starts a command in its own process group through a watcher process. If the caller dies, the watcher ends that group: SIGTERM first, then SIGKILL after a grace period. When the command returns leaving processes in that group, the watcher does the same and returns the command's own status once the group is empty or the grace period has ended; a command that leaves none returns at once. |
| `scan-context.ts`, `anchored-region.ts` | Read the marked regions of a pull request or Issue body one way for every check. |
| `markdown-table.ts` | Reads the tables of a Markdown page. |
| `github-crossing-files.ts` | Finds the hook scripts that write to GitHub. |
| `env-lint.ts` | Names the checks that read the environment and declare none. `vinaya doctor` uses it. |
| `workspace-escape.ts` | Finds file paths that leave their workspace package. |

## The rest of the folder

- `ops.ts`: the file operations `vinaya init` and `vinaya eject` share.
- `enforcement-controls.ts`, `local-gate-control.ts`: whether the gates that must be active are active.
- `glob-to-regex.ts`: the glob matching the runner and the documentation rules use.
- `ring0-hooks/`, `ring1-ci/`, `ring2-audits/`: code for the local hooks, the CI workflows and the audits after merge.
