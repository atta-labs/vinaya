# Built-in checks

The checks Vinaya ships. The [enforcement map](../doctrine/enforcement.md) says what each gate refuses and where it runs; this note says how the code is laid out, how a run behaves and how to add a check. The parts any process can use are described in [the shared gates note](../../../kernel/gates/README.md).

## Which file is which

| File or folder | What it holds |
| --- | --- |
| `registry.ts` | The list of built-in checks: one `CheckSpec` per check, paired with its ring. `coreCheckRegistry()` returns the specs. |
| `check.ts` | The `vinaya-check` command: reads the configuration, resolves which checks run, calls the runner, prints the results and sets the exit code. |
| `bin/check-<name>.ts` | One program per check. The runner starts it; it judges and reports. |
| `*-logic.ts` and the other non-test modules here | The rules a program in `bin/` calls. Some rules live in `../tools/` instead. |
| `standalone/` | Gates and tools of this repository that are started on their own, not through the registry. |
| `gate-audience.ts` | Which standalone gate ships as which check, and the ring of each check in `bin/`. |
| `core-check-cases.ts` | One planted fault for each check, run by `core-check-cases.test.ts`. |
| `registry-checks.ts`, `log-producer-graph.ts` | The rules of the `registry-gates` check. |
| `registry-scaffold.ts` | Writes a placeholder row in the enforcement map for a gate that has none. |
| `writing-rules.md` | The writing rules the prose checks apply. |

The runner is not here. It is `harness/kernel/gates/checks/runner.ts`.

## How a run works

```bash
bun harness/processes/vinaya-strict/checks/check.ts --all     # every check, except those with their own workflow
bun harness/processes/vinaya-strict/checks/check.ts <name>    # one check
bun harness/processes/vinaya-strict/checks/check.ts --plan    # what would run, and what environment each check declares
```

The installed command is `vinaya-check`.

`check.ts` first resolves the built-in list with the `checks` entries of `vinaya.config.json`. An entry with a built-in check's name replaces that check and needs a `reason`. A namespaced entry (`owner/name`) adds a check. If the configuration does not resolve, no check runs and the command fails.

### Together or one by one

Checks run **together**. The runner keeps at most as many running as the machine has processors and queues the rest; `--parallel=<n>` sets another number, and `--parallel=1` runs them one by one. No check may depend on another having run first. Each check is its own process, started directly and never through a shell.

### Which checks are skipped

| Reason shown | When |
| --- | --- |
| `excluded-by-caller` | The name is in `VINAYA_CHECK_EXCLUDE`. |
| `requires-open-pr, local-only` | `--local`, for a check that declares `requiresOpenPr`. Both hooks pass it. |
| `full-scope, pre-commit` | `--skip-full`, for a check with `scope: 'full'`. Only the commit hook passes it. |
| `no-matching-include-glob` | `--diff-only`, for a `scope: 'diff'` check whose `include` globs match no changed file. |

`--diff-only` compares with `BASE_SHA`, or `origin/main` when it is unset. It reads committed changes only, so a file that is only staged does not count. When no comparison can be read, nothing is skipped on that account. A `scope: 'full'` check ignores `--diff-only`.

### Time limit

A check that declares no `timeoutMs` has **30 seconds**. At its limit the runner sends SIGTERM to the check's whole process group, and SIGKILL two seconds later to whatever is left. The two dispatch checks declare a longer limit, `PRIOR_TRANCHE_CHECK_TIMEOUT_MS`, because they may read the forge twice with a wait between. `surface-scope` declares a far longer one, `GENERATED_OUTPUT_REPLAY_BUDGET_MS` (65 minutes), because it runs the repository's generators again.

### What each outcome means

A check exits 0 to pass and 1 to report findings. Each finding is one JSON line on standard error, written with `emitCheckError`. The runner discards standard output.

| Outcome | Meaning | Fails the run |
| --- | --- | --- |
| `pass` | Exit 0, and standard error holds nothing but findings. A `warning` finding may come with it. | No |
| `fail` | Exit 1, and standard error holds nothing but findings. | Yes, with one exception below |
| `error` | The check could not judge: another exit code, a line on standard error that is not a finding, a required variable that is not set, or a program that did not start. | Yes |
| `timeout` | No answer within the limit. It says nothing about the change. | Yes |
| `skipped` | Never started, for a reason above. It is not a pass. | No |

The exception: a check that declares `principalOwed` does not fail the run when every finding it reports is marked `pending`. It is waiting for a person, and nothing in the change can clear it.

`vinaya-check` exits 0 when nothing failed the run, 1 when something did, and 2 when the command names no check or an unknown one. An interrupted run stops its checks and exits 130 (SIGINT) or 143 (SIGTERM).

### What environment a check receives

A check does not inherit the caller's environment. It receives:

- `PATH`, `LANG`, `HOME`, `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and `TMPDIR`, when the caller has them;
- each key its `env` declaration names: `true` (required), `{ optional: true }`, `{ anyOf: [...] }` (at least one member required), or a fixed string;
- `VINAYA_CHECK_NAME`, set by the runner;
- `VINAYA_LOG_FOLDER_ONLY`, when the caller has it set to `1`.

A variable outside this list is absent, even when the check reads it. `VINAYA_COMMIT_HOOK` is `1` under the commit hook and unset in every other run, and reaches only a check that declares it.

## How to add a built-in check

1. **Write `bin/check-<name>.ts`.** Start it with `#!/usr/bin/env bun` and commit it executable (`git update-index --chmod=+x`). Exit 0 or 1, report through `emitCheckError`, and write nothing else to standard error. Read a setting through `../integration/config/read-settings.ts`, never from the settings file itself, and add a program that reads one to the list in `../tests/checks-settings.test.ts`.
2. **Register it in `registry.ts`.** Add `[spec, ring]` to `REGISTRY` with `name`, `run: bin('check-<name>')`, `scope`, `timeoutMs` and an `env` entry for every variable it reads. Add `requiresOpenPr`, `ownWorkflow`, `validates`, `advisory` or `principalOwed` only where `contract.ts` says they apply. A check with `ownWorkflow` also needs a workflow that runs it by name.
3. **Add its ring to `CLI_CHECK_RING`** in `gate-audience.ts`.
4. **Give it a case** in `core-check-cases.ts`: `CORE_CHECK_CASES` for a check a hook runs, `PULL_REQUEST_CASES` for a pull request check, `ISSUE_CASES` for an Issue check. Then update `core-check-cases.test.ts`: it pins counts, and also the names of the advisory checks, of the pull request checks by workflow, in order, and of the Issue checks.
5. **Add its name to the tests that list every check:** `registry-env.test.ts` and `repo-root-resolution.test.ts` in `../integration/gates/checks/`, and `log-entry-paths.test.ts` in `../integration/log/client/`.
6. **Update the tests that pin a kind of check,** when yours is one: `own-workflow.test.ts` for `ownWorkflow`; `sweeps-declare-include.test.ts` for a `scope: 'full'` check that reads the doctrine folder, which must also declare `include`. A check whose `include` covers the doctrine folder also goes in the list of check decisions in `../tests/lib/forge-write.test.ts`, which names every check that covers its pinned file.
7. **Add a row to the enforcement map,** with `product` as its audience and the program's path as its implementation. Raise the row counts in `../tools/registry-parse.test.ts`, `../integration/gates/checks/markdown-table.test.ts` and, for a ring 0 row, `../artifacts/docs/node-route.test.ts`.
8. **For a ring 0 row, add the program to `.vinaya/g7-exemptions.json`** with its reason, unless it writes to the Log itself. Then update `registry-gates.test.ts`, which pins the number of ring 0 programs, the number of them that reach the Log, the number of exemptions and every exemption with its reason.
9. **Update the package snapshot:** `bun scripts/package-compat/facts.ts --write`. The CLI build bundles every file in `bin/` without being told.
10. **Update the public site** under `apps/vinaya-portal/src/`: the row in `content/checks.ts` and the gate pages in `content/docs-tree/`. The counts are written by hand, both the total and the count of each group, in those pages and also in `app/(site)/docs/_lib/portal-docs.ts`, `app/(site)/docs/(guide)/process/checks/` (`page.tsx`, `ChecksCatalog.tsx`) and `app/(site)/harness/dev-review-loop/page.tsx`. Search the folder for the old number.
11. **Change `../loops/dev-review/loop.md` in the same branch.** `.vinaya/doc-owners` binds `registry.ts` to it.
12. **Write a changeset.** The check ships in the published CLI. The `changeset-coverage` check does not ask for one, because these files sit outside the package's own folder.

## What the hooks of this repository do besides running checks

The hooks are in `.vinaya/hooks`. The installed hooks of another repository may differ.

**`pre-commit`**, in order:

1. Biome on the staged files, applying safe fixes, then `git add` on each staged file. A file staged only in part is staged whole.
2. `bunx turbo typecheck --affected`.
3. The checks, with `--all --diff-only --local --skip-full`.

**`commit-msg`** runs no registered check. It refuses a message whose first line does not follow the repository's `Type(scope): Description` form.

**`pre-push`**, in order:

1. Biome, without fixing, on the files changed since the remote base.
2. Settles the push mode: `storage`, `ready` or `default`.
3. Reads git's list of pushed refs into `VINAYA_PUSH_REFS`. A push of only tags on commits the remote default branch already holds stops here and passes.
4. The checks, with `--all --local`.
5. A `storage` push stops here. The review loop uses it while no pull request is open.
6. `bunx turbo typecheck --affected`.
7. Asks whether the tests are deferred to the required CI check. Only a push the review loop or `vinaya vibe ship` marked can be.
8. Runs the selected tests. Here `scripts/test-suites/local-run.ts` chooses and runs them; a repository without that file uses `../integration/pre-push-select-tests.ts`. The result is recorded, so a later push can run what failed again.

When a review loop is watching the push, the hook also writes the progress of these steps for it.
