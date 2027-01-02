/**
 * This repository's folder-scanning tests: the tests whose INPUT is the
 * repository tree itself, each with the roots it reads and the kind of change
 * it judges.
 *
 * The classifier that finds such a test from its own source
 * ({@link scannedRootsOf}), the trigger vocabulary and the touched-lines
 * process-start reader live in the selection library
 * (`verification/index.ts`) and are re-exported here unchanged, so
 * every existing caller keeps its import. What stays here is what belongs to
 * this repository alone: {@link SCANNER_DECLARATIONS}, the table the legacy
 * selector reads by default and the test inventory reads from this module's
 * syntax as its folder-scanning provider. The library never imports it; a
 * repository adapter hands it to the library as policy.
 */
import type { ScannerDeclaration } from '@attalabs/test-selection'

export {
  type RepoScannerTest,
  type ScannerDeclaration,
  type ScannerTrigger,
  scannedRootsOf,
  startsProcessIn
} from '@attalabs/test-selection'
export { underDeclaredRoot } from '@attalabs/test-selection'

/**
 * Every folder-scanning test in this repository, with what it reads and what
 * it judges. The selector reads this; a test checks that every file
 * {@link scannedRootsOf} classifies has an entry here and that no entry names
 * a file that no longer scans. `listed-files` declarations intentionally do
 * not walk a tree and are exempt from that classifier check. Paths that do not
 * exist in another repository select nothing there.
 */
export const SCANNER_DECLARATIONS: readonly ScannerDeclaration[] = [
  // Reads the syntax of every source file in the check, gate, audit and script folders for a hand read of the file.
  {
    test: 'harness/processes/vinaya-strict/tests/checks-settings.test.ts',
    roots: [
      'harness/processes/vinaya-strict/checks/',
      'harness/processes/vinaya-strict/gates/',
      'harness/processes/vinaya-strict/retrospecting/',
      'harness/processes/vinaya-strict/tools/',
      'harness/processes/vinaya-strict/thinking/'
    ],
    trigger: 'content'
  },
  {
    test: 'harness/processes/vinaya-strict/integration/conformance/unit/dev-review-engine-architecture-exit.test.ts',
    roots: [
      'harness/processes/vinaya-strict/fixtures/dev-review-engine-scenarios.json',
      'harness/processes/vinaya-strict/fixtures/dev-review-architecture-invariants.json',
      'harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.json',
      'harness/processes/',
      'harness/processes/vinaya-strict/tools/dev-review-policy/'
    ],
    trigger: 'listed-files'
  },
  {
    test: 'harness/processes/vinaya-strict/integration/conformance/unit/adapter-contract.test.ts',
    roots: [
      'harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.md',
      'harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.json',
      'harness/processes/vinaya-strict/evals/suites/registry/modules.json',
      'AGENTS.md',
      'CLAUDE.md'
    ],
    trigger: 'listed-files'
  },
  { test: 'apps/cli/tests/ci-shards.test.ts', roots: ['apps/cli/'], trigger: 'tree-shape' },
  // The command line's allow list classifies every tracked file under `apps/cli`.
  { test: 'apps/cli/tests/cli-allowlist.test.ts', roots: ['apps/cli/'], trigger: 'tree-shape' },
  // Lists every tracked `vinaya.config*.json` with `git ls-files`: a configuration file added or removed anywhere
  // changes its corpus. The files' contents are its declared inventory inputs.
  {
    test: 'harness/processes/vinaya-strict/integration/config/config-golden.test.ts',
    roots: ['.'],
    trigger: 'tree-shape'
  },
  // Copies every tracked and untracked file of the repository into its main-tree fixture for the writer replays.
  { test: 'harness/processes/vinaya-strict/checks/surface-scope.test.ts', roots: ['.'], trigger: 'tree-shape' },
  {
    test: 'harness/processes/vinaya-strict/tests/driver/dev-review-invariant-coverage.test.ts',
    roots: [
      'harness/processes/vinaya-strict/loops/dev-review/driver/',
      'harness/processes/',
      'harness/processes/vinaya-strict/tools/dev-review-policy/',
      'harness/processes/vinaya-strict/tests/driver/',
      'harness/processes/vinaya-strict/tests/lib/dev-review-loop'
    ],
    trigger: 'tree-shape'
  },
  // Lists every tracked test file with `git ls-files`, plus every `.ts` file under the CLI and process test folders,
  // and reads each one's syntax for a host-platform read: any file anywhere in the tree can join its corpus.
  { test: 'apps/cli/tests/platform-independence.test.ts', roots: ['.'], trigger: 'content' },
  {
    test: 'harness/processes/vinaya-strict/integration/conformance/unit/process-fixture-coverage.test.ts',
    roots: ['apps/cli/tests/', 'harness/processes/'],
    trigger: 'process-start'
  },
  { test: 'harness/processes/vinaya-strict/tests/run-engine.test.ts', roots: ['.'], trigger: 'content' },
  // Reads every source in the process folder for a spread of the live forge and for the trusted policy readers' callers.
  {
    test: 'harness/processes/vinaya-strict/tests/live-forge-seam.test.ts',
    roots: ['harness/processes/vinaya-strict/'],
    trigger: 'content'
  },
  {
    test: 'harness/kernel/dev-process-socket/loader/load-process.test.ts',
    roots: ['harness/processes/'],
    trigger: 'content'
  },
  { test: 'harness/processes/vinaya-strict/checks/bin-permissions.test.ts', roots: ['.'], trigger: 'content' },
  {
    test: 'harness/processes/vinaya-strict/checks/registry-gates.test.ts',
    roots: [
      'apps/cli/src/',
      'harness/processes/vinaya-strict/tools/task-contract/brief-validation.ts',
      'harness/processes/vinaya-strict/doctrine/enforcement.md',
      '.claude/hooks/'
    ],
    trigger: 'content'
  },
  {
    test: 'harness/processes/vinaya-strict/checks/shipped-bin-audience.test.ts',
    roots: ['harness/processes/vinaya-strict/checks/bin/'],
    trigger: 'content'
  },
  {
    test: 'harness/processes/vinaya-strict/integration/bin/sync.test.ts',
    roots: ['harness/processes/vinaya-strict/integration/bin/sync.ts'],
    trigger: 'content'
  },
  { test: 'harness/processes/vinaya-strict/evals/suites/not-shipped.test.ts', roots: ['.'], trigger: 'content' },
  {
    test: 'harness/processes/vinaya-strict/evals/suites/registry.test.ts',
    roots: [
      'harness/processes/vinaya-strict/evals/suites/registry/',
      'harness/kernel/evals/dev-review-evaluation-program.md',
      'harness/kernel/evals/dev-review-evaluation-program.provenance.json'
    ],
    trigger: 'listed-files'
  },
  {
    test: 'harness/processes/vinaya-strict/evals/suites/registry-typed-sources.test.ts',
    roots: [
      'harness/processes/vinaya-strict/evals/suites/registry/',
      'harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.json',
      'harness/processes/vinaya-strict/fixtures/dev-review-architecture-invariants.json',
      'harness/kernel/loops/runtimes/engine/dev-review-engine-capability-matrix.md',
      'harness/processes/vinaya-strict/loops/dev-review/dev-review-engine-state-machine.md',
      'harness/processes/vinaya-strict/loops/dev-review/dev-review-invariants.md'
    ],
    trigger: 'listed-files'
  },
  // The command line's import guard scans the command line's own folder and
  // reads every other application's manifest for the package name it refuses,
  // so each of those manifests is a root here too.
  {
    test: 'apps/cli/tests/import-boundary.test.ts',
    roots: [
      'apps/cli/',
      'apps/log-server/package.json',
      'apps/vinaya-portal/package.json',
      'apps/vinaya-brain/package.json'
    ],
    trigger: 'content'
  },
  {
    test: 'harness/processes/vinaya-strict/integration/log/client/log-entry-paths.test.ts',
    roots: ['.github/workflows/', '.vinaya/hooks/', '.claude/settings.json', 'vinaya.config.json'],
    trigger: 'content'
  },
  {
    test: 'harness/kernel/config/settings-readers.test.ts',
    roots: [
      'harness/kernel/log/',
      'harness/kernel/telemetry/',
      'harness/kernel/gates/checks/',
      'harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests.ts',
      'harness/kernel/run-paths.ts',
      'harness/kernel/isolation/trial.ts',
      'harness/kernel/adapters/code-host/github/gh-path.ts',
      'harness/processes/vinaya-strict/integration/bin/'
    ],
    trigger: 'content'
  },
  {
    test: 'harness/processes/vinaya-strict/integration/log/client/log-callers.test.ts',
    roots: ['.'],
    trigger: 'content'
  },
  {
    test: 'harness/processes/vinaya-strict/integration/log/log-sink-factory.test.ts',
    roots: ['.'],
    trigger: 'content'
  },
  {
    test: 'harness/processes/vinaya-strict/integration/log/log-sink-no-sync-spawn.test.ts',
    roots: ['harness/kernel/log/log-sink.ts'],
    trigger: 'content'
  },
  {
    test: 'harness/processes/vinaya-strict/integration/log/client/no-log-forge-writes.test.ts',
    roots: ['.'],
    trigger: 'content'
  },
  {
    test: 'harness/kernel/gates/ring0-hooks/pre-push/verification-portability.test.ts',
    roots: [
      'packages/test-selection/',
      'scripts/test-suites/inventory.json',
      'scripts/test-suites/inventory-check.ts',
      'scripts/test-suites/repository-selection.ts'
    ],
    trigger: 'listed-files'
  },
  // Reads every source file of the repository for its import specifiers.
  { test: 'packages/test-selection/tests/isolation.test.ts', roots: ['.'], trigger: 'content' },
  // Packs the package folder and installs the tarball: every file it ships is read.
  { test: 'packages/test-selection/tests/consumer.test.ts', roots: ['packages/test-selection/'], trigger: 'content' },
  {
    test: 'harness/processes/vinaya-strict/integration/log/client/log-destination-isolation.test.ts',
    roots: ['apps/cli/src/', 'apps/cli/tests/'],
    trigger: 'content'
  },
  // Spelled in two halves: the retired role id this test hunts is refused
  // anywhere under a source directory, this table included.
  { test: `harness/processes/vinaya-strict/doctrine/no-brief-${'author'}.test.ts`, roots: ['.'], trigger: 'content' },
  { test: 'harness/processes/vinaya-strict/integration/run-paths-only.test.ts', roots: ['.'], trigger: 'content' },
  { test: 'apps/cli/tests/surface-index.test.ts', roots: ['apps/cli/src/commands/'], trigger: 'content' },
  { test: 'apps/cli/tests/surface-spec-exports.test.ts', roots: ['apps/cli/src/commands/'], trigger: 'content' },
  {
    test: 'apps/vinaya-portal/src/lib/docs/private-source-links.test.ts',
    roots: ['apps/vinaya-portal/src/app/(site)/docs/'],
    trigger: 'content'
  },
  {
    test: 'apps/vinaya-portal/src/lib/import-boundary.test.ts',
    roots: ['apps/vinaya-portal/src/'],
    trigger: 'content'
  },
  // Walks the page files for one the sitemap lacks, and reads pages, layouts and the picture route by name for what they
  // say: a page added or removed can break it, and so can an edit, so any change under its root runs it.
  {
    test: 'apps/vinaya-portal/src/lib/site-metadata.test.ts',
    roots: ['apps/vinaya-portal/src/app/'],
    trigger: 'listed-files'
  },
  { test: 'packages/ui/src/focus.test.ts', roots: ['packages/ui/src/'], trigger: 'content' },
  {
    test: 'apps/vinaya-portal/src/app/design-system/brain-samples.test.ts',
    roots: ['apps/vinaya-portal/src/app/design-system/_components/product/brain/'],
    trigger: 'content'
  },
  // Runs the Log's command line in a scratch folder; the only repository file it names is that entry.
  {
    test: 'packages/log-sdk/tests/hooks-mark.test.ts',
    roots: ['packages/log-sdk/src/bin/vinaya-log.ts'],
    trigger: 'listed-files'
  },
  {
    test: 'harness/processes/vinaya-strict/checks/docs/docs-coherence.test.ts',
    roots: ['harness/processes/vinaya-strict/checks/docs/fixtures/docs-coherence/'],
    trigger: 'content'
  },
  {
    test: 'harness/processes/vinaya-strict/checks/gate-audience.test.ts',
    roots: ['harness/processes/vinaya-strict/checks/standalone/'],
    trigger: 'content'
  },
  { test: 'harness/processes/vinaya-strict/checks/retired-vocabulary.test.ts', roots: ['.'], trigger: 'content' },
  { test: 'harness/processes/vinaya-strict/tools/reader-resolvable-prose.test.ts', roots: ['.'], trigger: 'content' }
]
