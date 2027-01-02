# harness/kernel/conformance

The conformance matrix of the task path, and the shared test support that keeps test runs apart from this computer's real state. Belongs to the "Any Process, One Harness" project.

[The conformance matrix](conformance.md) owns the folder; `matrix.test.ts` checks that its rows cite real tests.

All are in `unit/`.

| File | What it does |
| --- | --- |
| `test-env-preload.ts` | Loaded before the kernel's tests: cleans the inherited environment. |
| `process-fixture.ts` | Isolates the processes a test starts. |
| `process-registry.ts` | Records the processes a test run started, so they can be stopped. |
| `real-runtime-guard-core.ts` | Detects a test that wrote into the real runtime folder. |
| `test-temp.ts` | Temporary folders on disk with an owner, and their cleanup. |
| `test-temp-fixture.ts` | One test process's folder for heavy fixtures. |
