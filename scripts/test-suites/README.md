# Repository test runners

The root `package.json` pins the Bun runtime used by CI through `oven-sh/setup-bun`.
Use that version locally when running the repository suite. Bun 1.4.2 can lose a
synchronous child's exit after GC finalizes streams from earlier tests: the
private spawn event loop's poll accounting is corrupted, leaving a zombie child
and a busy loop. The runtime pin is 1.4.4, containing the upstream fix:
[oven-sh/bun#44581](https://github.com/oven-sh/bun/pull/44581).

`bun-runtime.test.ts` runs the upstream GC/piped-stream reproduction in an
asynchronously supervised child. It asserts that finalizers ran, the next child
was reaped without its timeout firing, and its output and exit status survived.
The child has both a synchronous-spawn timeout and an outer kill budget, so a
broken runtime cannot freeze the parent test runner. The fixture intentionally
uses synchronous spawns to exercise the runtime defect; do not convert those
calls to async spawns, which would stop testing it.

Run the regression with `bun test scripts/test-suites/bun-runtime.test.ts`.
The test is explicitly registered in `inventory.json` and the repository-suite
command of CI's `test-repository` job. The remaining tests keep their native suite commands,
including `--isolate` where their package declares it. The scheduler's watchdog in
`schedule.ts` remains an infrastructure backstop, not a substitute for this fix.

Every test file the CI schedule, a local push and a review round run starts in a
runner process of its own (`FILES_PER_RUNNER` in `schedule.ts`, which
`LOCAL_GROUP_FILE_CAP` in `local-run.ts` names), with its suite's runner, folder,
configuration, environment and preload. The watchdog is therefore a per-file
limit: `GROUP_TIME_LIMIT_MS`, fifteen minutes, applies to each runner start in
CI, on a push and in a review round alike. A runner still running at the limit
is stopped with `SIGKILL`, its file is run once more alone, and a second stop
fails that file alone as interrupted; no other file's result is discarded. A
runner that exits non-zero with a readable report naming a failing file is also
started once more, alone, under the same environment, folder and limits; a signal,
a stop at the limit, an unreadable report, a report naming no failing file and a
call of the real GitHub CLI are not retried. The file passes only when the second
run exits zero and its report names exactly its file as executed with none
failing, and it is then listed as passed on retry, with its failed file, on
standard error, in the step summary and in the run's result; otherwise the second
run's report decides it. Progress, the failed-runner list and the failed-files
record count only the deciding run. The
kill reaches only the runner itself, so a stopped file's own children may
outlive it. A push still stops after its first failing runner, which is now one
file. The failed-tests record is rewritten as each file's runner ends, so a file
that crashes, exits early or is killed leaves every file that finished before it
confirmed.

How many of those one-file runners run at once is one setting,
`VINAYA_TEST_CONCURRENCY`, a positive integer that `testConcurrency` in
`schedule.ts` reads and validates for the CI schedule, a push, a review round
and the exact receipt command alike; any other value is refused with a message
naming the setting, before any runner starts. The pre-push hook and the CI
workflow reach it through the environment. Unset, the default is four
(`DEFAULT_TEST_CONCURRENCY`, which reads `ROUND_TEST_FILE_CONCURRENCY`, N, from
the round-test lock in
`harness/processes/vinaya-strict/loops/dev-review/v2/round-test-lock.ts`). To
change it, set `VINAYA_TEST_CONCURRENCY` to another positive integer for the
push or the CI job; set it to `1` to go back to one file at a time, where each
file's runner starts only when the one before it ended and its output streams
as it comes. A review round's test run gets a fixed environment that never
carries a caller's setting, so the round sets it itself: N, capped at the
host's logical processors, one on a host with less than 8 GiB, and never below
one. The host's round-test slot rule counts the same N in test processes and
budgets each round 8 GiB: rounds testing at once = max(1, min(floor(logical
processors / N), floor(total memory / 8 GiB))), so the test processes of every
round together stay within the host's logical processors (a 12-processor,
36 GB machine runs three rounds of four files; a host with fewer processors
than N runs one round, at as many files as it has processors). Those figures
follow from the memory the computer has; a round also looks at what is
available. It takes a slot only while at least a tenth of the total plus 2 GiB
(or a quarter of the total where that is less) is available, after counting
2 GiB for each file of a slot taken less than two minutes ago, and it runs one
file for each 2 GiB above that tenth, at least one and never more than the
figure above. Until then it waits, holding no slot; when the available memory
is not known it takes its slot without this check. The 8 GiB per
round comes from one round at four files measured whole — the summed resident
memory of its process tree, test runners and the children they start — at
7378 MiB, since a few tests and their child processes use 2 to 5 GiB each. The
expected gain: a round testing alone
ran forty files in 69.5 s instead of 216.5 s, about 3.1 times faster; when
several rounds test at once each gets only its share of the cores (four of
twelve with three rounds), so each is faster than before but by less.
The plan lists its files largest first: `largestFilesFirst` in `schedule.ts`
orders the runner groups by the summed size in bytes of their test files in
the checkout, largest first, and groups of equal size by path. The plan a push
and a review round freeze (`freezeLocalPlan`) is in that order, and the command
line of `schedule.ts` puts every CI place in it after the schedule check, so
`--dry-run`, `--json` and `--run` list and run the same order and no test
changes place. A listed file the checkout does not hold counts as size zero
and stays in the plan. The sizes are read when the plan is made; no duration
or order is stored for a later run. A long file thus starts first instead of
running alone at the end while the other runners are idle.
Above one, runners start in plan order, never more than the
setting at once, each with its own report, its own per-file limit and its own
single retry, and each runner's output is captured and written as one block
when it ends, between its own group start and end lines, so concurrent runners
never interleave their lines. Every file's report is still judged on its own,
the result lists the files in plan order whatever order they ended in, and the
failed-tests record is rewritten after each file ends. A push that stops after
a failing file starts no further file, while files already running finish and
are judged: it has started only the first files of the ordered plan, and every
file that never started stays unconfirmed for the next push. The literal repository-suite command of CI's
`test-repository` job in `.github/workflows/ci.yml` is not scheduled and still runs its files in one
`bun test`.

`file-level-tests.json` is the one committed list of tests that selection must
keep at file level. It is a JSON object whose keys are list names; each list is
an object that maps a repository-relative path to the reason the file is on it.
It holds four lists: the two that keep a test at file level, `outside-call` and
`real-sandbox`, and the two of a review round's plan, `review-round` and
`review-round-left-out`. `outside-call` names the test files that still run with the
real GitHub CLI. Every other scheduled runner finds `gh-guard/gh` first on its
`PATH`: the scheduler copies it into a directory of its own per runner and
prepends that directory to the runner's starting `PATH`, never replacing it, so
a test's own fake `gh` put earlier on its own `PATH` still wins. The stand-in
records each call's arguments beside itself, prints that a test reached the real
GitHub CLI and exits non-zero. The scheduler fails any unlisted file whose
runner recorded a call, whatever the file's own outcome, so a test that
tolerates a failing `gh` still fails. A test that rebuilds `PATH` from scratch
drops the stand-in for its own children, a known gap. The list is measured, by
running every placement with the stand-in twice: once with a dummy `GH_TOKEN`
and once with no token variable at all, because a test that resolves its token
falls back to `gh auth token` only when no token variable is set. It may only
shrink: `scripts/test-suites/schedule.test.ts` fails when it names a file that
no longer exists or grows past its ceiling. A runner holds either only listed
files or only unlisted ones; the scheduler refuses a runner that mixes them.

The other list is `real-sandbox`: the files allowed to read the host
platform, because each one verifies or spawns the real confinement path of the
host it runs on. `apps/cli/tests/platform-independence.test.ts` reads that list
and checks every tracked test file in the repository against it. A file that
reads the host platform and is not on the list fails the check. A listed file
that no longer reads the platform also fails, until its entry is deleted. The
list may not grow past the ceiling the test keeps beside its walk, so the list
only shrinks, and every entry must give a non-empty reason. `inventory.json`
declares the file as a `semantic` input (`file-level-tests`) of every test that
reads it, so a change to it selects them. A test that reads it later must be
added to that input's readers.

A review round's plan is the smaller form of the local plan, made with
`local-run.ts select --review-round`, with one `--named <test file>` for each
further file the caller wants in it. The selection runs as for a push, but
always over the whole branch, compared with its merge base and never with an
earlier passing or refused run, whose records speak for whole selections. Of the
tests it planned, the round keeps only the test files the branch changed or
added; the test files in the folder of a changed file whose name starts with
that file's name; the tests every push runs whatever changed; the tests on the
`review-round` list; and the named files. A named path that is no test of the
inventory is refused. A list entry only keeps a test the selection picked: it
never adds one. The selection note carries `reviewRound.leftOut`, the number of
tests left out; the number that runs is the length of its `selected`. A note
without that field is a whole plan, and `select` without the option makes one.

A run of a round's plan proves nothing about the tests it left out. `run` reads
the form from the note: it writes the last result, and neither writes nor clears
the passing or the failed-tests record, and files no receipt. Each single file
it ran and passed may still be reused, as after any run.

Every test declared as reading the repository tree (`SCANNER_DECLARATIONS` in
`verification-scanner-policy.ts`) is on exactly one of the two round lists, with
a reason; `pre-push-scanner-triggers.test.ts` fails for one on neither. Choose
for a new rule test this way: put it on `review-round` when it checks a rule an
ordinary change can break and runs quickly enough for every round, and on
`review-round-left-out` when it takes minutes or mostly tests behaviour; say
why. A rule test that is not declared as reading the tree is listed on
`review-round` by hand. A test that compares the tree with a stored copy and is
on no list is found by the required check, which runs every test while
`prePush.roundTests` is set: that costs time, not safety.

Sandbox controller probes write their verdict directly to the inherited stdout
file descriptor before exiting. On Linux, newer Bun's `process.stdout.write`
loses output inside Codex's no-network reviewer sandbox, while `writeSync(1, …)`
works under the same policy. This opens no file and grants no network access.
The live suite checks an immediate refusal inside each generated role, and the
parent still requires a structured verdict as well as the refusal exit status;
missing output never counts as proof that a boundary held.

## Nightly selection safety check

<!-- VINAYA:CLAIM: scripts/ci/mutate-changes.ts contains:if (true as boolean) throw -->
<!-- VINAYA:CLAIM: scripts/ci/safety-check.ts contains:installAndBuild(mutatedDir) -->
The nightly check breaks the changed functions in each measured revision, then
installs, builds, and runs the suite on that tree. The inserted guard always
throws a diagnostic string when reached. The string requires no binding from
the original function. TypeScript still checks the original body with its usual
type narrowing and return inference, and the insertions preserve line numbers.

<!-- VINAYA:CLAIM: scripts/ci/safety-check.ts contains:export function stoppingFile( -->
A build can run the broken code of a file of the change, and stops there. When
the output of the failed install or build names a file the check has broken,
that file is written back as the original revision holds it and the build runs
again, once per broken file at most. The change's report line names each file
left unbroken. When none is left to break, the change is reported as having
nothing to break, with that reason. A build that fails for another reason leaves
the change unmeasured.

<!-- VINAYA:CLAIM: scripts/ci/safety-check.ts contains:id: `${placement}/${group.id}` -->
<!-- VINAYA:CLAIM: scripts/ci/safety-check.ts contains:else untrusted = untrustedRunners( -->
The check runs every placement of the schedule in one run, so it puts the
placement in front of each runner's name. A runner of the broken tree that ends
without a trustworthy report naming every scheduled file does not stop the
measurement: each of its tests that the selection left out is run alone, and the
job's log says how many run alone and why. A test whose runner, alone on the
broken tree, again leaves no such report counts as failing there. On the
original revision such a runner leaves the change unmeasured, as does a run
whose runner names cannot be trusted, such as a report for a runner nobody
scheduled.

<!-- VINAYA:CLAIM: scripts/ci/safety-check.ts contains:const COMMAND_TAIL_CHARS = 4096 -->
Each change reports how many tests the selection kept out of the suite total.
A `MISS` names a test left out of the selection that fails alone on the broken
tree and passes alone on the original revision. It also names the mutation
location when the test report supplies it, or lists the mutated functions in the
files the test read. An `UNMEASURED` line gives the reason measurement did not
run or finish, including a refused mutation. If an install, build, or other
command fails and no broken file is left unbroken for it, the report
includes up to the last 4,096 characters of each of standard output and standard
error. Install, build, and test subprocesses receive neither `GH_TOKEN` nor
`GITHUB_TOKEN`. Workflow command markers and carriage returns are escaped in
the log, and the job summary displays report lines as literal text.

<!-- VINAYA:CLAIM: scripts/ci/safety-check.ts contains:if (results.some((result) => result.misses.length > 0)) return 1 -->
<!-- VINAYA:CLAIM: scripts/ci/safety-check.ts contains:unmeasured.kind !== 'no-mutation')) return 2 -->
- Exit `0` means every change either measured clean or had nothing to break.
  A change with nothing to break still prints `UNMEASURED`.
- Exit `1` means at least one selection miss. Any unmeasured changes are
  reported as well.
- Exit `2` means there were no misses, but a failed step or a missing read
  record prevented a measurement.

## A red night

<!-- VINAYA:CLAIM: scripts/ci/nightly-report.ts contains:export const REPORT_LABEL = 'nightly-check-red' -->
<!-- VINAYA:CLAIM: scripts/ci/nightly-report.ts contains:jobs.filter((job) => job.conclusion !== 'success') -->
A red night of the selection safety check (`selection-safety.yml`) or the test
independence check (`test-independence.yml`) shows up as an open Issue labelled
`nightly-check-red`, one per check. The last job of each workflow runs
`scripts/ci/nightly-report.ts` after all the others, for the default branch only,
whether the run was scheduled or started by hand. A night is red when any job did
not succeed, a cancelled, timed-out or skipped job included. The first red night
opens the Issue with the date, the failed jobs, the report lines found in their
logs and the link to the run; each later red night adds a comment with the same.
A night on which every job succeeded adds one comment saying so, only once until
the next red night, and writes nothing when no Issue is open.

<!-- VINAYA:CLAIM: scripts/ci/nightly-report.ts contains:The logs of the failed jobs say: changes with a missed test -->
For the selection safety check, a red night says first how many changes the logs
of the failed jobs report with a missed test, how many they report as not
measured, and how many are unknown. Each job is one change. A job whose log has
both lines counts as a missed test; one whose log has neither, or cannot be read,
is unknown.

<!-- VINAYA:CLAIM: scripts/ci/nightly-report.ts contains:return gh([...request, '--allow-escape-sequences']) -->
A log with terminal codes is asked for with `gh api --allow-escape-sequences`,
and without the option only when `gh` says that it does not know it. Every
terminal code is removed before a line is read or kept.

Closing the Issue is a person's act: whoever has dealt with what it reports
closes it, and the next red night opens a new one. The reporter finds its Issue
by the label, its own authorship and a hidden marker line naming the check, so
keep the label and that line when editing it. A report job that fails turns the run red
and leaves the check jobs' own results as they were.
