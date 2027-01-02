# @attalabs/test-selection

## 0.7.1

### Patch Changes

- e5c5e9e: Select tests with missing or carried-over read records when any file changes, and keep recorded child-process reads when the test's imports do not reach the changed names.

## 0.7.0

### Minor Changes

- 6ff7b2b: A test whose record is outdated or incomplete, or whose last recording failed, is now also selected by what the record it has says it read, so a selection can hold more tests. `test-selection-record --merge` takes `--earlier <file>`: a test that could not be recorded keeps its entry from that record, marked `earlier`.

### Patch Changes

- cbcb111: A path added or deleted inside a new folder no longer selects every test that listed a folder far above it: it reaches a test through that listing only when the name directly below the listed folder appears or goes, or when the test listed it recursively. It still reaches every test whose recorded run read the new folder or anything beneath it.

## 0.6.0

### Minor Changes

- 4fcfa4e: The record path leaves a test out with two more declared rules: `declared-keys`, for a change confined to the key domains a settled input declares (a process definition read as `yaml`, its `version` key), and `prose-only`, for a change that alters only paragraph and list text of a settled document. Each selects only the declared readers and the readers of any edge over the file, and keeps today's selection for any other change, an added, deleted or unparsable file, and a file with no declaration.

## 0.5.0

### Minor Changes

- b6d8a9c: Selection takes a table of path aliases (`SelectionPolicy.pathAliases`, `FileSelectionOptions.pathAliases`, and the `pathAliases` key of the consumer config) and follows an aliased import the way it follows a relative one, in both its compiler walk and its text-scan walk. `resolveAliasedSpecifier` maps an aliased specifier to the repository path it names. With no table, nothing changes.

### Patch Changes

- 2b4ba6b: A process builds the compiler graph once per set of inputs: a repeated selection over the same files, manifests, entrypoints, compiler and workspace links reuses the graph and reports a program time of 0, and any change to one of them builds it again. `GraphInput` gains an optional `workspaceKey`; a direct caller of `buildCompilerGraph` that omits it still builds afresh on every call.

## 0.4.0

### Minor Changes

- c5f7c7b: Skip dependency-list-only edits to workspace manifests for recorded Bun tests whose only manifest open came from the module loader. This applies to hoisted installs, where installed module resolution comes from `node_modules`. Manifest data reads and independent selection reasons still select tests.
- e1ab127: Compare text `bun.lock` changes package by package for recorded dependency reads by default. Export `readBunLockIdentity` for Node and Bun, and honor a caller's `bun-lock` parser when supplied.
- a9e48ea: The `test-selection` command takes `--fetch-record`: it looks for the read record of the base commit, or of the nearest of the nine commits before it that has one, either kept under the git directory or fetched with `gh`, and selects with it. The package exports the search as `findReadRecord`, with `RECORD_WORKFLOW_FILE` and `RECORD_ARTIFACT_PREFIX`.
- 608096c: Add `--help` and `-h` to `test-selection` and `test-selection-record`. Both print usage and flag details to standard output and exit successfully without requiring a git repository.
- d8f202e: When the head inventory omits a package with an unsupported test runner or a test file outside any suite, `test-selection` prints both counts in a single warning on standard error. The command still exits with status zero after printing the plan.
- 1afec3e: Discover pnpm workspace members from the root `pnpm-workspace.yaml` so their tests and cross-package imports participate in test selection.
- db741b1: Add `test-selection-setup`, which writes the GitHub Actions workflow that records every push to a repository's default branch.

### Patch Changes

- e54fbcd: The `repository` field of both packages' manifests names the GitHub repository `atta-labs/vinaya`, so the links the npm registry shows for each package lead to this repository.
- 88b7c2d: `--fetch-record` no longer fails the command when no download folder can be made, and a download that runs out of time stops the search's use of `gh` instead of trying every run of every candidate commit. The workflow `test-selection-setup` writes runs `sudo apt-get update` before installing `strace`. The README's opening names the two parts of the package that reach GitHub.

## 0.3.0

### Minor Changes

- 625d877: The `test-selection` command takes two optional flags. `--record <file>` passes a read record a CI job produced to the selection, so a test with a valid record is decided by what it read. `--config <file>` reads a consumer config — a JSON document stating the import walk's depth, files a test reads without importing them and their readers, folder-scanning tests, programs tests start, data folders, always-run obligations and whole-suite policies — and selects with it. A missing or invalid record or config prints one message and exits 2, naming the offending key for a config. With neither flag the command prints the same plan as before.
- 4a4c523: A read record can now say which folders a test's own code listed (`scanned`), apart from the folders Bun's module resolver listed to load a module (`listed`). With `scanned` in the record, a file added to or deleted from a folder selects only the tests whose code listed that folder, the tests that read a name there the new name can shadow (`mod.tsx` or `mod/` beside `mod.ts`), and, for a name the loader reads by convention (`package.json`, `tsconfig.json`, `jsconfig.json`, `bunfig.toml`, a `.env` name), every test that listed it. A new module beside modules a test only loads no longer selects that test. A record without `scanned` selects as before, and pass reuse still covers every listed folder. The read recorder fills `scanned` from a listing probe it preloads first in each Bun run, from the listings of every process the probe did not run in, and from tests whose source resolves a module specifier or mocks a module.
- a96385b: The package now ships the read recorder and its listing probe, with a `test-selection-record` command. On Linux with `strace`, the command runs each test file of the repository's inventory (built from its workspace manifests, as `test-selection` builds it) in its own traced process, with the probe preloaded in each Bun run, and writes `read-record.json`, the record `selectTests` takes as `records`. `--shard <i>/<n>` records one slice and `--merge <dir>` merges the slices; off Linux, or without `strace`, it exits 2 with one message. From code, `recordReads` and `recordCommand` take the inventory, runner launch, run-outcome check, time limit and dependency input as arguments, so a repository with its own inventory and runner reports records through the same code.
- eebac0b: The read recorder now writes a version-2 record. For each file a test read, it stores how many times the test's own process opened it successfully (its threads count as part of that process) in `opens`, and in `childOpens` it lists the files a child process opened. For a Bun run it also stores Bun's line coverage in `coverage`: for each source file the lcov report lists, the lines Bun instrumented and the lines the test executed, both as line ranges. A Vitest run's entry has no coverage, which means the coverage is unknown.
  
  The trace now also follows `chdir` and `fchdir`, and a thread's change of folder applies to its whole process. An open counts only when its result is a file descriptor, including a result printed on a `<... resumed>` line. Every read, failed lookup and listed folder a version-1 record held is still recorded.
  
  `isReadRecord` accepts versions 1 and 2 and refuses any other version. A merge refuses shards that wrote different versions. Selection does not read the new fields yet, so a version-1 record selects the same tests as before. New exports: `READ_RECORD_VERSION`, `ReadRecordVersion`, `FileCoverage`, `LineSpan`, `lineSpans`, `fileCoverage`, `coverageOfLcov`, `coverageOfRun`, `withCoverage` and `LCOV_FILE`.
- 4ff0bd1: Selection by recorded reads now leaves out a test that read a changed file when the change cannot have reached it: every hunk of the file is body-only or an inert addition, the test's recorded coverage shows it never entered a changed function, its own process opened the file once and loaded it, and no child process opened it. Any missing fact keeps the test, a test on the `real-sandbox` or `outside-call` list of `scripts/test-suites/file-level-tests.json` is always kept, and the rule applies only on the record's own platform. A version-1 record selects as before. The plan names every test a record left out, and why, in `records.leftOut`, including the tests the existing exported-name narrowing leaves out. `SelectionPolicy.fileLevel` carries the two lists and enters the policy's identity.
- 9340593: The package exports `classifyHunks`, which classifies each hunk of a change to one TypeScript file from the file's two texts: `body-only` when the hunk lies strictly inside one function's body and that function's signature and enclosing declarations are unchanged (naming the function, with its body span and the spans of the functions nested in it on both sides), `inert-addition` when it only adds top-level declarations that do nothing at load and bind no name the old text wrote (listing the names and any type-only import specifiers), and `unclassified` otherwise. A new, deleted, renamed, non-`.ts` or test file, a file that does not parse or has a load-time error, and a file without the TypeScript API are unclassified throughout, as is every hunk of a file with one unclassified hunk. No existing selection result changes.
- 6bd3608: A repository with no inventory program of its own now gets its test plan from one call or one command. `workspaceInventory(repo, revision)` builds one commit's inventory view from the repository's own manifests, read only through the reader it is given: a suite for each workspace package, and for the root package, whose `test` script starts `bun test` or Vitest, and each test-named file as a test of the deepest suite folder holding it. It also lists the packages it left out, with the reason (no `test` script, or another runner), and the test files under no suite folder. The new `test-selection` command takes `--base` and `--head` commits, selects for the whole repository it is started in, and prints one JSON document: the planned tests, one group per runner start with its runner, working directory and file arguments, the fallback scopes and what the inventory left out. It starts no test and writes no file.

### Patch Changes

- e44c6bf: A file added to or deleted from a folder the recorded run did not list now reaches a test through a listed folder above it only when some folder on its path is absent on the other side: at the earlier revision for an added path, at the later one for a deleted one, whether that folder lies below the listed folder, is the listed folder itself, or lies above it. A new file inside folders that exist on both sides, such as every pull request's `.changeset/` entry, no longer selects every test whose code listed the root, and deleting the whole tree a test listed still selects it. Each added or deleted `PathChange` the selection builds, between the base and the head and between the record's commit and the base alike, carries that folder as `newFolder`, read once from the two revisions' file lists; a change without it walks as before. The dispatch child-process test's survivor check also sends the zero signal again when a process state reads empty, and counts the launch as gone only when that signal fails, so a launch that exits between the zero signal and the state read is no longer counted as running, and a failed `ps` hides no survivor.
- 2d05d17: A test file the read recorder runs under the tracer now gets ten times its per-case time limit, and a recorded test that does not pass logs the end of its output. Tracing every file call slows a case about ten times, so limits sized for untraced runs failed slow cases, and the recorder ran each test with its output thrown away, so the log never said which case failed. This repository's recorder scales a Bun run's `--timeout` by ten (or adds Bun's default times ten) and sets `VINAYA_TEST_TIME_SCALE=10`, which the dev-review-loop fixture reads to scale its subprocess budget; untraced runs keep today's limits. The package's recorder now reads both output streams of a run and, for a test that did not pass while recorded, logs the newest 40 lines, cut to their newest 4,000 characters, under the failure line; the output is never written into the record.

## 0.2.0

### Minor Changes

- 069011f: Test selection is now the standalone package `@attalabs/test-selection`, and its one entry point, `selectTests`, holds every selection rule: the change graph, recorded reads, static fallbacks, obligations, failed-test reruns, whole-suite runs, the branch-side rule after a default-branch merge, and reuse of earlier complete passes. The push gate and CI call it with the same policy and run exactly its planned tests; every complete test-file pass, from a push, a CI shard or a hand run, is kept under a key of what the test reads and reused while that key holds.
