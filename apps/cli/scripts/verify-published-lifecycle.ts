#!/usr/bin/env bun
/**
 * Installs `@attalabs/vinaya` from the PUBLIC npm registry into a scratch
 * directory outside this repo and exercises the full shipped-command
 * lifecycle against the real published artifact — never this workspace's
 * local source. The coverage set is derived from `@attalabs/vinaya-sources`'
 * `COMMANDS` registry (current source), not hand-maintained here.
 *
 * The version under test is READ FROM `apps/cli/package.json`, not pinned
 * here. It was a hand-maintained constant, and the failure mode of that was
 * silent in the worst direction: the constant sat at `0.4.6` while the
 * registry moved to `0.6.0`, so a green run certified an artifact three
 * releases old and said nothing about the one actually shipping. A stale pin
 * cannot fail loudly, because the version it names is a real published
 * version that really does pass — the run is honest about the wrong subject.
 *
 * Deriving it means the script always targets the version `main` currently
 * claims to be. A red row after a version bump means the published artifact
 * genuinely diverges from what current source promises (the 0.1.0-era run of
 * this script caught exactly that four ways at once: two commands
 * missing, a stale check count, and a missing `.vinaya/doc-owners` — all one
 * root cause, source ahead of publish).
 *
 * The one ordering constraint this creates is worth stating, because it is
 * the normal release sequence rather than an edge case: between merging the
 * Version Packages PR and running `changeset publish`, `package.json` names
 * a version the registry does not have yet, so the default mode cannot pass.
 * That window is exactly what `--local-pack` is for.
 *
 * `--local-pack` runs the same lifecycle against an `npm pack` of THIS
 * working tree instead of the registry spec (the tarball's `prepack` builds
 * the bundle and copies the doctrine, so it is the exact artifact a publish
 * would ship). This is the pre-publish leg: source that is ahead of the
 * registry is *supposed* to print red rows in the default mode, and this
 * flag is how to prove those rows go green before any version is published.
 *
 * One limit holds in this mode: the generated git hooks pin
 * `npx --yes @attalabs/vinaya@<version>` (see `artifacts.ts`'s hook block), so
 * a row that runs an installed hook exercises the registry copy, not the
 * tarball, and fails while that version is unpublished.
 *
 * Counts are never written here by hand: `formatRunReport`'s own footer counts
 * the rows at runtime, from `COMMANDS` and the program table.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TASK_TOOL_NAMES } from '@harness/kernel/tools/catalog/task-tools'
import { trancheLabel } from '@harness/workflow/tools/task-contract/forge/labels'
import { COMMANDS } from '@harness/workflow/integration/commands.js'
import { PROGRAMS } from '@harness/workflow/tools/programs.js'
import { LEGACY_PUBLISHED_DOCTRINE_LAYOUT } from '@harness/workflow/tools/legacy-paths'
// Current source's registry, read to derive the expectation the published
// artifact is measured against — the same "derive, never hand-maintain"
// discipline this script already applies to the command coverage set.
import { coreCheckRegistry } from '@harness/workflow/checks/registry.js'
import { runsUnderAll } from '@harness/kernel/gates/checks/registry'
// Same discipline again for the `init` exercise below: the
// core-artifact expectation is read back from the manifest `init` itself
// writes, via the same schema and filename `init.ts` uses, rather than a
// hand-maintained list that can silently fall behind what `init` grows to
// write.
import { LOCAL_CONFIG_FILENAME, VinayaConfigSchema } from '@harness/workflow/integration/config/compose.js'
import { resolveHookDir } from '@harness/kernel/connectors/git/detect.js'
import { removeLabel, removeTask } from '@harness/kernel/adapters/tracker/github-issues/task-commands'
import { resolveTracker } from '@harness/kernel/adapters/tracker/resolve-tracker'
import type { Group } from '@harness/kernel/adapters/tracker/tracker'
import { proveInstalledBrain } from './verify-brain-install'

// `..` from `apps/cli/scripts/` is the package root — the same derivation
// `--local-pack` already uses to find the tree it packs, so both modes read
// their version from one source and cannot disagree about what is under test.
const CLI_PKG_DIR = fileURLToPath(new URL('..', import.meta.url))
const PUBLISHED_VERSION = (
  JSON.parse(readFileSync(join(CLI_PKG_DIR, 'package.json'), 'utf-8')) as { name: string; version: string }
).version
const PACKAGE_SPEC = `@attalabs/vinaya@${PUBLISHED_VERSION}`

// The real repo the `archive tranche` exercise below reaches (see
// `exerciseArchiveTranche`) — read from THIS checkout's own `origin` remote,
// the same regex `detectGitRepo` (lib/detect.ts) uses, rather than
// hand-maintaining an owner/repo string that would point a fork's run at the
// upstream repo instead of itself. A function, not a module-level constant:
// importing this file (the coverage test does) must run no git call.
function hostRepoFlag(): string {
  const url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: CLI_PKG_DIR, encoding: 'utf8' }).trim()
  const m = url.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/)
  if (!m) throw new Error(`could not parse a GitHub owner/repo from this checkout's origin remote: "${url}"`)
  return `${m[1]}/${m[2]}`
}

// What the run is actually testing — the registry spec by default, or the
// locally packed tarball under `--local-pack`. `specLabel` is set once in
// `main` before any exercise runs; the report header reads it.
//
// `expectedVersion` is const because both modes now resolve to the same
// number — it is this package's own version either way, so `--local-pack` has
// nothing left to override. That is the point of deriving rather than pinning.
let specLabel = PACKAGE_SPEC
const expectedVersion = PUBLISHED_VERSION

// ---------------------------------------------------------------------------
// Workspace-root guard — the whole point is testing the PUBLISHED artifact in
// isolation, never accidentally resolving this monorepo's local source. Run
// against the mkdtemp'd scratch root the instant it exists, before anything
// else touches it. A `vinaya.config.json` or a `package.json` carrying a
// `workspaces` field anywhere above the scratch root means TMPDIR (or the
// platform default) resolved somewhere it should not have.
// ---------------------------------------------------------------------------
function assertOutsideWorkspace(dir: string): void {
  let cur = dir
  for (;;) {
    const configPath = join(cur, 'vinaya.config.json')
    if (existsSync(configPath)) {
      throw new Error(
        `refusing to run: found ${configPath} above the scratch directory — this would test local ` +
          'workspace/adopter config instead of the isolated published artifact.'
      )
    }
    const pkgPath = join(cur, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { workspaces?: unknown }
        if (pkg.workspaces) {
          throw new Error(
            `refusing to run: found a workspace root at ${pkgPath} above the scratch directory — this script ` +
              'must run against an isolated published-artifact install, never inside a monorepo workspace.'
          )
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('refusing to run')) throw err
        // malformed package.json above the scratch dir — not this script's concern, keep walking up.
      }
    }
    const parent = dirname(cur)
    if (parent === cur) return
    cur = parent
  }
}

// ---------------------------------------------------------------------------
// Snapshot + hash-diff (Part 4 — eject byte-identity proof)
// ---------------------------------------------------------------------------
type Snapshot = Map<string, string>

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

/**
 * Which checks `check --all` should report — derived from CURRENT source's
 * registry, filtered by the SAME `runsUnderAll` predicate `check.ts` ships (a
 * check with its own workflow would otherwise be evaluated twice and report
 * under two names). This was once a literal count (`15`), and a count was
 * wrong for the same reason the version pin was: `review-gate` gained
 * `ownWorkflow` and dropped out of `--all`, so the published artifact
 * correctly reported 14 while the script called that a regression. A
 * hand-maintained count cannot distinguish "published is stale" — the thing
 * this row exists to catch — from "the expectation is stale", and it
 * silently blames the artifact either way. Worse, a count is blind to the
 * one regression class this row most needs to catch: a check dropped from
 * BOTH the current registry and the published artifact leaves the two
 * numbers equal and the row green, exactly when a name has silently gone
 * missing everywhere at once.
 *
 * A sorted NAME list closes that gap — the published artifact's `--all
 * --json` output already carries a `name` per check (`CheckOutcome.name`),
 * so comparing sets by name, not counting them, is possible with no change
 * to `check --all`'s output contract. It also makes a red row actionable: the
 * `detail` string below names exactly which checks are missing or
 * unexpected, instead of leaving the operator to diff two integers by hand.
 *
 * Importing the predicate rather than re-deriving `!ownWorkflow` here closes
 * the same gap one level down: a second selection condition added to `--all`
 * reaches this expectation automatically instead of turning it stale.
 */
const EXPECTED_ALL_CHECK_NAMES = coreCheckRegistry()
  .filter(runsUnderAll)
  .map((s) => s.name)
  .sort()

/**
 * Where CURRENT source says this fixture's hook belongs, and whether the
 * published artifact put one there. `resolveHookDir` is the function `init`
 * itself uses, so the expectation tracks the product rather than restating
 * it — the same reason the version and the check registry are read rather
 * than written down.
 *
 * It must be ONE directory, not a set. An earlier revision of this fix
 * accepted a `pre-commit` in any of the three shapes, which read as tolerance
 * and was actually proof loss: this fixture is a bare `git init` with no
 * `.husky` and no active raw hooks, so the resolver deterministically
 * promises the tracked directory, and a published artifact regressing to
 * untracked `.git/hooks` — precisely the clone-survival defect this repo just
 * fixed — would have passed green. Widening a probe to stop it failing is how
 * a check stops being able to detect the thing it exists for.
 *
 * And it must be resolved on the PRISTINE fixture, before `init` runs. The
 * resolver reads the tree it is given: an artifact that wrongly wrote
 * `.git/hooks/pre-commit` would leave an active raw hook behind, and a
 * post-init call would then legitimately answer `.git/hooks` and agree with
 * the regression it was meant to catch. Predicting first and comparing after
 * is what makes this an assertion rather than a restatement.
 *
 * Two copies of this probe both named `.git/hooks` alone before, which
 * stopped being where a fresh install writes once hooks became tracked, and
 * neither could notice because the version under test was pinned to a release
 * predating the move. One function now, called from both places.
 */
function hookInstalledIn(fixtureDir: string, expected: string): boolean {
  return existsSync(join(fixtureDir, ...expected.split('/'), 'pre-commit'))
}

// Resolved once in `main` against the pristine fixture, before `init` runs —
// see `hookInstalledIn` for why the timing is load-bearing. Both the `init`
// exercise and the pre-flight guard read it.
let expectedHookDir = ''

/**
 * Walks `root` recursively. `.git` is skipped except `.git/hooks` — the one
 * `.git`-internal path `vinaya init`/`eject` ever touches, and only on the
 * legacy shape (a repo whose `.git/hooks` already holds active raw hooks).
 * The tracked `.vinaya/hooks` and `.husky` shapes are ordinary working-tree
 * directories and are walked like anything else. Everything else under `.git`
 * (objects, index, refs) churns for reasons unrelated to vinaya and would
 * make the diff noisy rather than meaningful.
 *
 * `.git/config` is deliberately NOT walked, which is worth knowing when
 * reading an eject diff: arming and unsetting `core.hooksPath` is invisible
 * to this snapshot, so the hook ROUTING is not what these rows compare — only
 * the files.
 */
function walk(dir: string, relBase: string, out: Snapshot): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (rel === '.git') {
        const hooksAbs = join(abs, 'hooks')
        if (existsSync(hooksAbs)) walk(hooksAbs, '.git/hooks', out)
        continue
      }
      walk(abs, rel, out)
    } else if (entry.isFile()) {
      out.set(rel, sha256(readFileSync(abs)))
    }
  }
}

function snapshot(root: string): Snapshot {
  const out: Snapshot = new Map()
  walk(root, '', out)
  return out
}

function diffSnapshots(pre: Snapshot, post: Snapshot): { added: string[]; removed: string[]; changed: string[] } {
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  for (const [path, hash] of post) {
    if (!pre.has(path)) added.push(path)
    else if (pre.get(path) !== hash) changed.push(path)
  }
  for (const path of pre.keys()) {
    if (!post.has(path)) removed.push(path)
  }
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() }
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------
type RunResult = { status: number; stdout: string; stderr: string }

function run(bin: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): RunResult {
  const result = spawnSync(bin, args, { cwd, encoding: 'utf8', ...(env ? { env } : {}) })
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

/**
 * A program's own `bin`, beside the command line's in the install's `node_modules/.bin`: every program the
 * process's program table names ships as its own `bin`, never a command the command line routes.
 */
function programBin(cliBin: string, name: string): string {
  return join(dirname(cliBin), name)
}

// ---------------------------------------------------------------------------
// Per-command exercises. Every `status: 'shipped'` entry in `COMMANDS` must
// have a matching key here OR in `EXEMPTIONS` below — checked at start,
// before any network/filesystem work, so a registry that grows silently
// under-covered fails loudly instead of quietly passing fewer commands.
// ---------------------------------------------------------------------------
// `not-run` is an exercise this computer cannot run at all: neither passed nor failed, and counted apart.
type Outcome = { status: 'pass' | 'fail' | 'not-run'; detail: string }
type Ctx = { bin: string; fixtureDir: string; homeDir: string }

// The environment the offline-state exercises run under: `HOME` points into
// the run's scratch root, so the default runtime folder, log folder and cache
// land there and never in the machine's own Vinaya home; and the variables
// that would change how the log destination resolves are removed — a CI host
// (`GITHUB_ACTIONS`) turns the folder destination into none, and an
// unattended caller (`VINAYA_HOST`, `VINAYA_ROLE`, `VINAYA_UNATTENDED`) reads
// its destination from the default branch over the forge.
const ISOLATED_ENV_REMOVED = ['GITHUB_ACTIONS', 'VINAYA_HOST', 'VINAYA_ROLE', 'VINAYA_UNATTENDED'] as const

function isolatedEnv(homeDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: homeDir }
  for (const name of ISOLATED_ENV_REMOVED) delete env[name]
  return env
}

/**
 * Runs `fn` with `patch` merged into the fixture's `vinaya.config.json`, then
 * writes the file's exact original bytes back — on every path, including a
 * throw — so the `eject` byte-identity proof sees the config `init` wrote.
 */
async function withConfigPatch<T>(
  fixtureDir: string,
  patch: (config: Record<string, unknown>) => void,
  fn: () => T | Promise<T>
): Promise<T> {
  const configPath = join(fixtureDir, LOCAL_CONFIG_FILENAME)
  const original = readFileSync(configPath)
  try {
    const config = JSON.parse(original.toString('utf-8')) as Record<string, unknown>
    patch(config)
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf-8')
    return await fn()
  } finally {
    writeFileSync(configPath, original)
  }
}

// Declared once so the `log emit` exercise and the config patch cannot
// disagree about the event's name or fields.
const LOG_PROBE_EVENT = 'lifecycle.probe'
const LOG_PROBE_FIELDS = { note: 'text' } as const

const ADR_PROOF_DIR = 'docs/decisions'
const ADR_PROOF_RECORD = `${ADR_PROOF_DIR}/0001-lifecycle-proof-record.md`
const ADR_PROOF_INDEX = `${ADR_PROOF_DIR}/README.md`

/** Waits for a spawned child to close, killing it at \`deadlineMs\` so a hung server cannot hang the run. */
function collectUntilClosed(
  child: ReturnType<typeof spawn>,
  deadlineMs: number
): Promise<{ stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString()
    })
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString()
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, deadlineMs)
    child.on('close', () => {
      clearTimeout(timer)
      resolve({ stdout, stderr, timedOut })
    })
  })
}

const DOC_OWNERS_PATH = '.vinaya/doc-owners'
const PROJECTS_REGISTRY_PATH_LOCAL = '.vinaya/projects.md'

// Manifest entries the "core artifacts" gate below deliberately does not
// require, each named with its reason — the excluded set stays as legible as
// the included one.
const CORE_INIT_EXCLUSIONS = new Set<string>([
  // The known, tracked gap (the published version predates the doc-owners starter) — checked separately
  // below (`docOwnersWritten`), never a blocker for the rest of the
  // lifecycle proof.
  DOC_OWNERS_PATH
])

/**
 * The manifest artifacts every downstream exercise needs `init` to have
 * written — read back from the manifest `init` itself wrote into this
 * fixture's `vinaya.config.json` (`managed.files`, the same file and schema
 * `init.ts`'s own `readManifest` uses), minus `CORE_INIT_EXCLUSIONS`. Never a
 * hand-maintained list: this file's own header already states why (the
 * version pin went stale at `0.4.6` while the registry moved on;
 * `EXPECTED_ALL_CHECK_NAMES` above tells the same story for the check-name
 * set) — a prose count is the one place that discipline had not yet been
 * applied, and it went stale twice: one comment here said "five of six", the
 * array held four entries, and the assertion text printed "all 6" — three
 * disagreeing answers to one question, in one file. Must be
 * called AFTER `init --yes` has run against `fixtureDir`; called once inside
 * the `init` exercise and again by the outer gate that follows it, so
 * neither can disagree with the other or with what is actually on disk.
 */
function deriveCoreInitArtifacts(fixtureDir: string): string[] {
  const configPath = join(fixtureDir, LOCAL_CONFIG_FILENAME)
  if (!existsSync(configPath)) return []
  try {
    const managed = VinayaConfigSchema.parse(JSON.parse(readFileSync(configPath, 'utf-8'))).managed
    return (managed?.files ?? []).filter((p) => !CORE_INIT_EXCLUSIONS.has(p))
  } catch {
    return []
  }
}

// `new noop-check`'s target is DERIVED — the first entry `coreCheckRegistry()`
// (current source, same import EXPECTED_ALL_CHECK_NAMES above already uses)
// returns — never a hand-picked id, so a renamed/removed core check cannot
// leave this pointing at a dead one. One constant, reused by the exercise
// below AND by `SCRATCH_FIXTURE_PATHS`, so the scaffold path neither drifts
// nor needs restating.
const NOOP_CHECK_TARGET = coreCheckRegistry()[0]?.name
if (!NOOP_CHECK_TARGET) {
  throw new Error('coreCheckRegistry() returned no entries — cannot pick a target for the `new noop-check` exercise')
}

// The registration key for the `new role` exercise below — namespaced
// (`isValidNamespacedKey` refuses a bare id), same `lifecycle/` prefix
// `new check`'s own fixture key already uses above.
const NEW_ROLE_KEY = 'lifecycle/proof-role'
const NEW_ROLE_ID = 'proof-role'

// This script's OWN scratch files, written by the exercises that run between
// the pre-init and post-eject snapshots (`pr create` fixture
// bodies, `new check`'s scaffold, `init product`'s registry row). Never
// vinaya-owned, never touched by `eject` — real byte-identity noise unrelated
// to the question "does eject reverse init exactly", so excluded from the
// Part 4 diff. `.vinaya/projects.md` in particular is deliberately excluded
// from `eject`'s reversal by design (vinaya-architecture skill) — the
// registry row is adopter-declared data, not vinaya-owned scaffolding.
const SCRATCH_FIXTURE_PATHS = new Set([
  '.pr-body-fixture.md',
  '.commit-msg-good.txt',
  '.commit-msg-bad.txt',
  'scripts/vinaya-checks/proof-check.ts',
  `vinaya/checks/${NOOP_CHECK_TARGET}.ts`,
  `vinaya/roles/${NEW_ROLE_ID}.md`,
  PROJECTS_REGISTRY_PATH_LOCAL,
  ADR_PROOF_RECORD,
  ADR_PROOF_INDEX
])

const PR_BODY_FIXTURE = `Tier: 1
Project: vinaya
Closes #705

## Summary
Fixture body used only by verify-published-lifecycle.ts's \`pr create --validate-only\`
exercise — never actually opened as a PR (--validate-only, no network write).

## Test Plan
- [ ] **[agent]** N/A — fixture only, not a real change.
`

export const EXEMPTIONS: Record<string, string> = {
  'findings judge':
    'Records a judgement of an observed finding under a Git user name, and a clean machine holds no finding. Its behaviour is exercised with stored run summaries and an injected Git user in apps/cli/tests/findings-command.test.ts.',
  'findings plan':
    'Links a task to an observed finding, and a clean machine holds none. Its behaviour is exercised with stored run summaries and proposals in apps/cli/tests/findings-command.test.ts.',
  'findings dismiss':
    'Dismisses an observed finding, and a clean machine holds none. Its behaviour is exercised with stored run summaries in apps/cli/tests/findings-command.test.ts.',
  'findings reopen':
    'Reopens an observed finding, and a clean machine holds none. Its behaviour is exercised with stored run summaries in apps/cli/tests/findings-command.test.ts.',
  'council investigate':
    'Starts a real agent session on a finding, which needs an installed agent, its credentials and observed runs. Every behaviour is exercised with a fake session, clock and folders in apps/cli/tests/council-command.test.ts.',
  'council next':
    "Reads the setting from the default branch's configuration on the forge and may start a real agent session; a clean machine has neither. Every behaviour is exercised with stand-in dependencies, and the typed command with a stand-in forge client, in apps/cli/tests/council-command.test.ts.",
  'council advise':
    "Answers the question of a paused task, which a clean machine does not hold, reads the setting from the default branch's configuration and the brief from the forge, and starts real agent sessions. Every behaviour is exercised with stand-in dependencies in apps/cli/tests/council-command.test.ts and harness/processes/vinaya-strict/tools/council/advise.test.ts.",
  'council show':
    'Prints a stored proposal, and a clean machine holds none. Its behaviour is exercised with stored proposals in apps/cli/tests/council-command.test.ts.',
  'council decide':
    'Rewrites a stored proposal under a Git user name, and a clean machine holds neither. Its behaviour is exercised with a stored proposal and an injected Git user in apps/cli/tests/council-command.test.ts.',
  'lessons find':
    "Reads merged pull requests' reviews from the forge and starts real agent sessions, which a clean machine has neither of. Every behaviour is exercised with a stand-in code host, session and folders in apps/cli/tests/lessons-command.test.ts and harness/processes/vinaya-strict/tools/lessons/find.test.ts.",
  'lessons show':
    'Prints a kept lesson, and a clean machine holds none. Its behaviour is exercised with kept lessons in apps/cli/tests/lessons-command.test.ts.',
  'lessons decide':
    'Decides on a kept lesson under a Git user name, and a clean machine holds none; accepting also reads LESSONS.md from the forge. Its behaviour is exercised with kept lessons, a stand-in default branch and an injected Git user in apps/cli/tests/lessons-command.test.ts.',
  pause:
    "`pause` writes the pause record of the whole machine, in the parent of the task runtime folder outside the scratch root, so a real run would stop the invoking user's own work. Writing, keeping, lifting and its refusals are proven in harness/processes/vinaya-strict/loops/dev-review/run-control/host-pause.test.ts.",
  'batch run':
    'Reads the published tranche from the forge. Snapshot validation and durable recording are exercised with a fake forge source in harness/processes/vinaya-strict/loops/dev-review/run-control/batch-start.test.ts.',
  'batch status':
    'Live batches require a host-local batch record and a forge read. The status projection and both output formats are exercised with a fake forge in batch-status.test.ts.',
  'vinaya-pr-verify-evidence':
    "`pr verify-evidence` reads the target pull request's body and head via `gh pr view <n> --json body," +
    'headRefOid` UNCONDITIONALLY — there is no offline path, and the comparison is meaningless without a real ' +
    'published block to compare against. Same forge/credential boundary as `review post` and `archive` above. ' +
    "It also requires a CLEAN checkout at that pull request's head and refuses from a subdirectory, none of " +
    "which this script's shared fixtureDir can supply. Its own guards — repo-root cwd, clean worktree, " +
    'BASE_SHA override, head binding — are each proven against the real binary in ' +
    'tests/commands/pr-verify-evidence-cwd.test.ts and the comparison logic in ' +
    'harness/processes/vinaya-strict/tools/pr-report/pr-verify-evidence-logic.test.ts.',
  'vinaya-tokens':
    "`tokens` collects a role's usage from the host's own session transcript, which no fixture directory has: " +
    'the pointer file is written by a Stop hook during a real agent session, and `--transcript` needs a real ' +
    'JSONL transcript to summarize. **PRE-EXISTING GAP, not introduced by the change that added this note.** ' +
    '`tokens` has been `status: shipped` and unlisted here since it landed, so this script refused on `main` ' +
    'before `pr verify-evidence` existed. Recorded as an exemption rather than left as a silent refusal so ' +
    'the script runs at all; whether a synthetic-transcript exercise is worth building is a separate question.',
  'vinaya-archive':
    '`archive` is a ring-2 post-merge mechanism: it resolves merged PRs and their associated Issues from the ' +
    'live forge (`gh` reads against real merge history) UNCONDITIONALLY — there is no dry-run path that skips ' +
    'the forge. Exercising it genuinely would require a real repo with real merged task PRs and real `gh` ' +
    "credentials reaching the network beyond the npm install, which this script's boundary forbids (same " +
    'forge-credential boundary).',
  'vinaya-review-post':
    "`review post` resolves the target PR's real head via `gh pr view <n> --json headRefOid` UNCONDITIONALLY, " +
    'before it renders anything — the whole point of the command is that the sha is forge-resolved and never ' +
    'caller-supplied, so there is no flag that skips it and no honest way to add one. It then POSTS a comment ' +
    'and re-reads it back to self-verify, which is a forge WRITE against a real PR — further outside this ' +
    "script's credential-free boundary than the read-only exemptions above. `pr edit`'s escape (pass only " +
    '`--title`, skipping the body fetch) has no analogue here: everything reachable before `resolveHeadSha` is ' +
    'argument validation — `parseFlags`, the `--role` enum, and the `requireFlag`/`requireTokenField` calls for ' +
    '`--pr`/`--task-id`/`--model`/`--tokens-in`/`--tokens-out`/`--cost` — and exercising a command rejecting a ' +
    'bad flag is not exercising the command. This also requires forge credentials; exempt for that reason. ' +
    "What `tests/review-post.test.ts` covers against this workspace's source is the PURE surface it imports: " +
    'findings parsing, flag parsing, comment rendering, `isNoneFoundClaim`, and the two self-verify ' +
    'predicates. It does NOT import `reviewPostCommand`, so every refusal that function holds is proven ' +
    'neither here nor there: a BLOCKER finding with `--verdict APPROVE`, a CRITICAL/HIGH finding with ' +
    '`--verdict PASS`, and `--secrets` claiming "none found" with no `--secrets-evidence-file`. Those three ' +
    'are the mechanical guards `reviewer.md` and `security.md` delegate to this command. That is a real, ' +
    'stated coverage gap in the role-guard layer, not a claim of coverage; closing it needs a unit test ' +
    "around `reviewPostCommand` with its `gh` seam injected, which is its own change, not this script's.",
  'vinaya-task-brief':
    '`task brief` posts the frozen brief as an Issue comment — a FORGE WRITE against a real Issue. Its logic is ' +
    'proven in tests/commands/task.test.ts.',
  'task run':
    '`task run` makes FORGE WRITES and starts a live Developer session on a SUBSCRIPTION LOGIN, neither of which ' +
    "this script's credential-free boundary allows. Its logic is proven in harness/processes/vinaya-strict/tests/commands/task-run.test.ts, " +
    'harness/processes/vinaya-strict/tests/lib/task-run.test.ts and harness/processes/vinaya-strict/tests/task-run-engine.test.ts.',
  build:
    'Dispatches a Planner on a subscription login, runs a plan review, publishes Issues and starts a batch, which requires a vendor login, a Principal forge credential and live forge writes. The planning, review, approval, publication, batch start and second-run paths are exercised with a fake dispatch, fake planner operations and a fake batch start in harness/processes/vinaya-strict/loops/dev-review/run-control/build.test.ts.',
  'vibe check':
    "Installs the dependencies of a throwaway worktree of the person's repository from the registry and runs its own lint, registered checks and type check, which needs a whole repository with a lockfile and network access to the registry. The private commit, the throwaway worktree, every step's findings and the worktree left unchanged are exercised against fixture repositories in harness/processes/vinaya-strict/integration/vibe-check.test.ts.",
  'vibe review':
    'Runs the code and security reviewers on an open pull request and posts their verdicts, which requires reviewer logins, live CI and a Principal forge credential. The verdict path is exercised with a fake forge and fake dispatches in harness/processes/vinaya-strict/loops/dev-review/run-control/vibe-review.test.ts.',
  'vibe ship':
    'Dispatches a Planner on a subscription login, publishes an Issue and opens a pull request, which requires a vendor login, a Principal forge credential and live forge writes. The draft, approval, brief freeze, push, pull request, Log marking and update path is exercised with a fake dispatch, fake planner operations and programs, and a local remote in harness/processes/vinaya-strict/loops/dev-review/run-control/vibe-ship.test.ts.',
  'task continue':
    "`task continue` reads the runs recorded in the machine's runtime folder, outside the scratch root, asks the FORGE " +
    'whether each pull request merged, and starts live agent runs on a SUBSCRIPTION LOGIN. Its logic is proven in ' +
    'harness/processes/vinaya-strict/loops/dev-review/run-control/task-continue.test.ts.',
  'task switch':
    "`task switch` resolves the task on the FORGE and moves its Engine checkpoint in the machine's task runtime " +
    'folder, outside the scratch root. Its logic is proven in harness/processes/vinaya-strict/tests/lib/task-switch.test.ts.',
  'task status':
    '`task status` lists every open task Issue on the FORGE before it prints anything — a FORGE READ with no ' +
    'offline path. Its logic is proven in harness/processes/vinaya-strict/tests/commands/task-status.test.ts and ' +
    'harness/processes/vinaya-strict/tests/lib/task-status.test.ts.',
  'vinaya-task-sweep':
    "`task sweep` classifies folders by FORGE state and deletes from the machine's Vinaya home, which lies outside " +
    "the scratch root, so a real run would delete the invoking user's own task folders. Its logic is proven in " +
    'harness/processes/vinaya-strict/tests/commands/task-sweep.test.ts and harness/processes/vinaya-strict/tests/lib/task-sweep.test.ts.',
  'pr rule':
    '`pr rule` posts a ruling comment on a real pull request — a FORGE WRITE. Its logic is proven in ' +
    'tests/commands/pr-rule.test.ts.',
  'task rule':
    '`task rule` posts a ruling comment on a real task Issue — a FORGE WRITE. Its logic is proven in ' +
    'tests/commands/pr-rule.test.ts.',
  'vinaya-pr-snapshot':
    '`pr snapshot` reads a real pull request and its task Issue over the FORGE REST API (network destination ' +
    'api.github.com) with a forge credential — a FORGE READ with no offline path.',
  'vinaya-review-status':
    "`review status` reads the pull request's comments and head from the FORGE UNCONDITIONALLY — a FORGE READ. " +
    'Its logic is proven in tests/commands/review-status.test.ts.',
  'vinaya-archive tranches':
    '`archive tranches` reads tranche Issues and Milestones from the FORGE and writes archive state there — a ' +
    'FORGE READ and WRITE. Same boundary as `archive` and `archive tranche`; its logic is proven in ' +
    'tests/archive.test.ts.',
  'vinaya-dispatch':
    '`dispatch` starts a HEADLESS AGENT SESSION on a SUBSCRIPTION LOGIN. Its logic is proven in ' +
    'harness/processes/vinaya-strict/tests/commands/dispatch.test.ts and the three dispatch test files under harness/processes/vinaya-strict/tests/lib/dispatch/.',
  'vinaya-log-selftest':
    '`log selftest` passes only against a LOG SERVER (network destination: the configured `logs.url`) with an ' +
    'INGEST credential and a READ credential; a folder destination ends in a named failure by design, so a ' +
    'credential-free run can only assert the failure, not the command. Its logic is proven in ' +
    'tests/commands/log-selftest.test.ts.',
  'vinaya-log-send':
    '`log send` delivers to a LOG SERVER (network destination: the configured `logs.url`) with an INGEST ' +
    'credential; a folder destination exits 1 by design. Its logic is proven in tests/commands/log-send.test.ts.',
  'vinaya-select-tests':
    '`vinaya-select-tests` is the test selector the generated pre-push hook runs inside a push, against a git push context and the runtime directory of its task; a credential-free fixture has neither. Its shipped file is asserted by tests/conformance/packed-push-progress.test.ts and its logic by the pre-push suites under harness/kernel/gates/ring0-hooks/pre-push/.',
  'vinaya-changed-files':
    '`vinaya-changed-files` is the changed-files lister the generated pre-push hook runs inside a push, against a git push context and the runtime directory of its task; a credential-free fixture has neither. Its shipped file is asserted by tests/conformance/packed-push-progress.test.ts and its logic by the pre-push suites under harness/kernel/gates/ring0-hooks/pre-push/.',
  'vinaya-cache-test-run':
    '`vinaya-cache-test-run` is the test-run cache writer the generated pre-push hook runs inside a push, against a git push context and the runtime directory of its task; a credential-free fixture has neither. Its shipped file is asserted by tests/conformance/packed-push-progress.test.ts and its logic by the pre-push suites under harness/kernel/gates/ring0-hooks/pre-push/.',
  'vinaya-record-tests':
    '`vinaya-record-tests` is the test-run recorder the generated pre-push hook runs inside a push, against a git push context and the runtime directory of its task; a credential-free fixture has neither. Its shipped file is asserted by tests/conformance/packed-push-progress.test.ts and its logic by the pre-push suites under harness/kernel/gates/ring0-hooks/pre-push/.',
  'vinaya-push-mode':
    '`vinaya-push-mode` is the push-mode reader the generated pre-push hook runs inside a push, against a git push context and the runtime directory of its task; a credential-free fixture has neither. Its shipped file is asserted by tests/conformance/packed-push-progress.test.ts and its logic by the pre-push suites under harness/kernel/gates/ring0-hooks/pre-push/.',
  'vinaya-tag-only-push':
    '`vinaya-tag-only-push` is the tag-only push reader the self-hosted pre-push hook runs inside a push, against the refs git hands the hook; a credential-free fixture has none. Its logic is asserted by harness/kernel/gates/ring0-hooks/pre-push/tag-only-push.test.ts and its place in the hook by harness/processes/vinaya-strict/integration/pre-push-tag-only.test.ts.',
  'vinaya-ready-policy':
    '`vinaya-ready-policy` is the ready-push policy reader the self-hosted pre-push hook runs inside a push, against the runtime directory of a live task run; a credential-free fixture has neither. Its logic is asserted by harness/processes/vinaya-strict/tools/pre-push-ready-policy.test.ts and its place in the governed hook by harness/processes/vinaya-strict/integration/pre-push-tag-only.test.ts.',
  'vinaya-push-progress':
    '`vinaya-push-progress` is the progress helper the generated pre-push hook runs inside a push, against a git push context and the runtime directory of its task; a credential-free fixture has neither. Its shipped file is asserted by tests/conformance/packed-push-progress.test.ts and its logic by the pre-push suites under harness/kernel/gates/ring0-hooks/pre-push/.',
  'vinaya-push-progress-observer':
    "`vinaya-push-progress-observer` is started by the review loop's driver around a push and exits once that driver " +
    'is gone; a credential-free fixture has no driver. Its packed start is proven by tests/conformance/packed-push-progress.test.ts.',
  'vinaya-dev-bridge':
    "`vinaya-dev-bridge` connects an agent's sandbox to the review loop's driver-run tool host over that driver's " +
    'socket; a credential-free fixture runs no driver. Its logic is proven in harness/kernel/tools/host/ and ' +
    'harness/processes/vinaya-strict/integration/tools/host/role-grants-bridge.test.ts.',
  'vinaya-run-engine':
    '`vinaya-run-engine` is the Engine runner `task run` starts with `bun` for a task Issue: a live run reads that ' +
    'Issue and its frozen brief from the FORGE and launches coding agents, which a credential-free fixture has ' +
    'neither of. Its built program, dry-run from an assembled package in another repository, is proven by ' +
    'tests/engine-runner-install.test.ts.',
  'vinaya-supervised-command':
    '`vinaya-supervised-command` is the wrapper the Engine runner starts each supervised ready-push command under, ' +
    'with a control pipe and a result channel on descriptors 3 and 4 that only that runner opens; a credential-free ' +
    'fixture runs no runner. Its built file is asserted by tests/engine-runner-install.test.ts and its logic by ' +
    'harness/processes/vinaya-strict/tests/recovery/ready-gate.test.ts.',
  'vinaya-audit':
    '`vinaya-audit` reads branches and pushes from the FORGE and writes findings there — a FORGE READ and WRITE. ' +
    'Its logic is proven in harness/processes/vinaya-strict/gates/ring2-audits/.'
}

export const EXERCISES: Record<string, (ctx: Ctx) => Outcome | Promise<Outcome>> = {
  help: ({ bin, fixtureDir }) => {
    const r = run(bin, ['help'], fixtureDir)
    const ok = r.status === 0 && /vinaya/i.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}, ${r.stdout.split('\n').length} lines of help text`
    }
  },

  version: ({ bin, fixtureDir }) => {
    const plain = run(bin, ['version'], fixtureDir)
    const json = run(bin, ['version', '--json'], fixtureDir)
    let jsonOk = false
    try {
      const parsed = JSON.parse(json.stdout) as { schema?: number; data?: { version?: string } }
      jsonOk = parsed.schema === 1 && parsed.data?.version === expectedVersion
    } catch {
      jsonOk = false
    }
    const ok = plain.status === 0 && plain.stdout.trim() === expectedVersion && json.status === 0 && jsonOk
    return { status: ok ? 'pass' : 'fail', detail: `plain: "${plain.stdout.trim()}", --json schema/version: ${jsonOk}` }
  },

  init: ({ bin, fixtureDir }) => {
    const r = run(bin, ['init', '--yes'], fixtureDir)
    const coreArtifacts = deriveCoreInitArtifacts(fixtureDir)
    const coreWritten = coreArtifacts.length > 0 && coreArtifacts.every((p) => existsSync(join(fixtureDir, p)))
    const hookInstalled = hookInstalledIn(fixtureDir, expectedHookDir)
    const docOwnersWritten = existsSync(join(fixtureDir, DOC_OWNERS_PATH))
    const coreOk = r.status === 0 && coreWritten && hookInstalled
    return {
      status: coreOk && docOwnersWritten ? 'pass' : 'fail',
      detail: coreOk
        ? docOwnersWritten
          ? `exit ${r.status}, all ${coreArtifacts.length} manifest artifacts written, hook installed at ${expectedHookDir}`
          : `exit ${r.status}, ${DOC_OWNERS_PATH} missing from published output`
        : `exit ${r.status}, core artifacts written: ${coreWritten}, hook at ${expectedHookDir} (where current source resolves for this fixture): ${hookInstalled}`
    }
  },

  'init product': ({ bin, fixtureDir }) => {
    const r = run(bin, ['init', 'product', 'demo-product', '--yes'], fixtureDir)
    // No `origin` remote (by design, §11) — the label write is skipped, but
    // the registry row write is NOT: `runInitProduct` writes/appends
    // `.vinaya/projects.md` unconditionally (vinaya-architecture skill).
    const registryPath = join(fixtureDir, PROJECTS_REGISTRY_PATH_LOCAL)
    const registryWritten = existsSync(registryPath) && readFileSync(registryPath, 'utf-8').includes('| demo-product |')
    const ok = r.status === 0 && /scaffolded/.test(r.stdout) && registryWritten
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}: ${r.stdout.trim().split('\n').pop()}, registry row written: ${registryWritten}`
    }
  },

  'vinaya-check': ({ bin, fixtureDir }) => {
    const r = run(programBin(bin, 'vinaya-check'), ['--all', '--json'], fixtureDir)
    let reportedNames: string[] | null = null
    try {
      const parsed = JSON.parse(r.stdout) as { data?: { checks?: Array<{ name?: unknown }> } }
      const checks = parsed.data?.checks
      if (Array.isArray(checks)) {
        reportedNames = checks
          .map((c) => (typeof c?.name === 'string' ? c.name : `<unnamed:${String(c?.name)}>`))
          .sort()
      }
    } catch {
      reportedNames = null
    }

    // Kept distinguishable from a membership mismatch: a malformed/unparseable
    // payload is a different failure mode (the artifact's output contract
    // broke) from "the artifact's output parsed fine but the names disagree".
    if (reportedNames === null) {
      return {
        status: 'fail',
        detail:
          `expected ${EXPECTED_ALL_CHECK_NAMES.length} checks under --all (${EXPECTED_ALL_CHECK_NAMES.join(', ')}), ` +
          'but published output did not parse as the expected { data: { checks: [{ name, ... }] } } envelope'
      }
    }

    const missing = EXPECTED_ALL_CHECK_NAMES.filter((n) => !reportedNames?.includes(n))
    const unexpected = reportedNames.filter((n) => !EXPECTED_ALL_CHECK_NAMES.includes(n))
    const ok = missing.length === 0 && unexpected.length === 0
    return {
      status: ok ? 'pass' : 'fail',
      detail: ok
        ? `all ${EXPECTED_ALL_CHECK_NAMES.length} expected checks reported under --all: ${EXPECTED_ALL_CHECK_NAMES.join(', ')}`
        : `checks under --all diverge from current source's registry — missing: [${missing.join(', ')}], unexpected: [${unexpected.join(', ')}]`
    }
  },

  'new check': ({ bin, fixtureDir }) => {
    // `lifecycle/proof-check`, NOT a bare `proof-check`. `newCheckCommand`
    // refuses any key that is not `<namespace>/<name>` (`isValidNamespacedKey`)
    // — `vinaya check` refuses a whole run over a key it cannot resolve, so a
    // bare name would brick every check invocation in the adopting repo. This
    // row sat red against the published artifact and nobody could see it: the
    // script had already refused to start over the `pr report` coverage gap,
    // so the stale argument here was never reached. Restoring the script
    // surfaced it on the first run.
    //
    // The file on disk is named for the segment AFTER the slash, so the
    // scaffold path — and `SCRATCH_FIXTURE_PATHS`' entry for it — is unchanged.
    const r = run(bin, ['new', 'check', 'lifecycle/proof-check'], fixtureDir)
    const created = existsSync(join(fixtureDir, 'scripts', 'vinaya-checks', 'proof-check.ts'))
    const ok = r.status === 0 && created
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}, scaffold created: ${created}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  'vinaya-pr create': ({ bin, fixtureDir }) => {
    const bodyPath = join(fixtureDir, '.pr-body-fixture.md')
    writeFileSync(bodyPath, PR_BODY_FIXTURE, 'utf-8')
    const r = run(
      programBin(bin, 'vinaya-pr'),
      ['create', '--title', 'Chore: verify published lifecycle', '--body-file', bodyPath, '--validate-only'],
      fixtureDir
    )
    const ok = r.status === 0 && /PASS/i.test(r.stdout)
    return { status: ok ? 'pass' : 'fail', detail: `exit ${r.status}: ${r.stdout.trim() || r.stderr.trim()}` }
  },

  'vinaya-pr edit': ({ bin, fixtureDir }) => {
    // `--title` only, no `--body-file`: `prEditCommand` skips its forge fetch
    // entirely when `body === null` — a real, network-free exercise of the
    // command, without a forge credential.
    const r = run(
      programBin(bin, 'vinaya-pr'),
      ['edit', '999999', '--title', 'Chore: verify published lifecycle edit', '--validate-only'],
      fixtureDir
    )
    const ok = r.status === 0 && /PASS/i.test(r.stdout)
    return { status: ok ? 'pass' : 'fail', detail: `exit ${r.status}: ${r.stdout.trim() || r.stderr.trim()}` }
  },

  'vinaya-pr-report': ({ bin, fixtureDir }) => {
    // No `--write`: the block goes to stdout, so this exercise leaves the
    // fixture untouched and stays out of Part 4's byte-identity diff. The
    // write path is the same `buildReport` output routed through
    // `replaceEvidenceBlock`; what is under test here is that the PUBLISHED
    // artifact can produce the block at all.
    //
    // This row reaches `gh`, and stays offline only INCIDENTALLY. Group A is
    // genuinely git-only — `resolveMergeBase` tries `origin/main`, gets
    // nothing (the fixture adds no remote, §11), and falls back to plain
    // `main`, which the fixture has. Group B is not: it shells to this same
    // installed CLI's `check --all --diff-only`, and `dead-branch-push` is
    // `scope: 'full'`, which `--diff-only` never skips, so its `fetchPrState`
    // runs `gh pr list` unconditionally. That call fails on local repo
    // resolution before any API request precisely BECAUSE the fixture has no
    // remote, and the check fails open to UNKNOWN. Do not restate this as
    // "no gh" — the exemptions above exempt commands for reaching `gh`
    // through that very code path, and the two claims cannot both hold.
    // The added forge surface is nil either way: the `check` exercise above
    // already runs the strictly larger `check --all --json` on this fixture.
    //
    // The assertion is on the HEAD SHA, not merely on the block's delimiters:
    // an emitter that printed a well-formed but empty Group A would satisfy a
    // marker-only check, and "verified: no changes" versus "never verified
    // anything" being the same bytes is the exact failure `computeGroupA`
    // refuses. Comparing against the fixture's real HEAD proves Group A ran.
    //
    // Exit code is deliberately not asserted: `pr report` exits 1 when any
    // attested gate fails, and whether the fixture's own gate suite is green
    // is a fact about the fixture, not about whether the published command
    // works. Exit 2 (usage) and a refusal (exit 1 with no block on stdout)
    // both still fail this row, because the block assertion below is what
    // carries it.
    //
    // `rev-parse` is guarded rather than left to `git()`'s throw: an exception
    // escaping into the run loop would abort the whole sweep over one row's
    // setup step, and a row that cannot establish its own precondition should
    // redden itself, not take the other rows with it. Not yet a file-wide
    // property — other rows still make unguarded `git()` calls from inside
    // the same loop — so this is the shape to copy, not one to assume.
    let head = ''
    try {
      head = git(fixtureDir, ['rev-parse', 'HEAD'])
    } catch {
      head = ''
    }
    const r = run(programBin(bin, 'vinaya-pr-report'), [], fixtureDir)
    const hasBlock =
      r.stdout.includes('<!-- VINAYA:EVIDENCE:START -->') && r.stdout.includes('<!-- VINAYA:EVIDENCE:END -->')
    const bindsHead = head.length > 0 && r.stdout.includes(head)
    const ok = hasBlock && bindsHead
    return {
      status: ok ? 'pass' : 'fail',
      detail: ok
        ? `exit ${r.status}, VINAYA:EVIDENCE block emitted and bound to fixture head ${head.slice(0, 7)}`
        : `exit ${r.status}, block delimiters: ${hasBlock}, bound to head ${head.slice(0, 7) || '<unresolved>'}: ${bindsHead} — ${(r.stdout.trim() || r.stderr.trim()).slice(0, 200)}`
    }
  },

  doctor: ({ bin, fixtureDir }) => {
    const r = run(bin, ['doctor', '--json'], fixtureDir)
    let installOk = false
    try {
      const parsed = JSON.parse(r.stdout) as { data?: { findings?: Array<{ check: string; severity: string }> } }
      const findings = parsed.data?.findings ?? []
      installOk = findings.some((f) => f.check === 'config' && (f.severity === 'ok' || f.severity === 'info'))
    } catch {
      installOk = false
    }
    // doctor's overall exit code is gh-auth/branch-protection-dependent
    // (environment, not this script) — the real assertion is that it read
    // back the install this script just performed, not a fixed exit code.
    const ok = (r.status === 0 || r.status === 1) && installOk
    return { status: ok ? 'pass' : 'fail', detail: `exit ${r.status}, recognized this run's install: ${installOk}` }
  },

  stats: ({ bin, fixtureDir, homeDir }) => {
    // `--local` reads no server; under the scratch `HOME` the store and the empty local copy land there, and the
    // twelve answers print from an empty store.
    const r = run(bin, ['stats', '--local'], fixtureDir, isolatedEnv(homeDir))
    const printed = (r.stdout.match(/^Question \d+:/gm) ?? []).length
    const ok = r.status === 0 && printed === 10 && /confidence/i.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}, numbered questions printed: ${printed}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  findings: ({ bin, fixtureDir, homeDir }) => {
    // Read only: under the scratch `HOME` the store is empty, so the command prints not enough data with its coverage.
    const r = run(bin, ['findings', '--json'], fixtureDir, isolatedEnv(homeDir))
    let ok = false
    try {
      const parsed = JSON.parse(r.stdout) as { status?: string; coverage?: unknown }
      ok = r.status === 0 && typeof parsed.status === 'string' && parsed.coverage !== undefined
    } catch {
      ok = false
    }
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  'council send': ({ bin, fixtureDir, homeDir }) => {
    // Under the scratch `HOME` no proposal or decision is held, so there is nothing to write and it exits 0.
    const r = run(bin, ['council', 'send'], fixtureDir, isolatedEnv(homeDir))
    const ok = r.status === 0 && /nothing to send/i.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  'lessons list': ({ bin, fixtureDir, homeDir }) => {
    // Read only: under the scratch `HOME` no lesson is kept, so the command says so and exits 0.
    const r = run(bin, ['lessons', 'list'], fixtureDir, isolatedEnv(homeDir))
    const ok = r.status === 0 && /no lessons are kept/i.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: ok ? 'exit 0, no lessons are kept' : `exit ${r.status}: ${r.stdout}${r.stderr}`
    }
  },

  'config list': ({ bin, fixtureDir, homeDir }) => {
    // Read only: the fixture has no forge repository, so the list says the default branch was not read and exits 0.
    const r = run(bin, ['config', 'list'], fixtureDir, isolatedEnv(homeDir))
    const ok = r.status === 0 && /rings\.ring2_asyncAudits/.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  'config get': ({ bin, fixtureDir, homeDir }) => {
    const r = run(bin, ['config', 'get', 'rings.ring2_asyncAudits'], fixtureDir, isolatedEnv(homeDir))
    const ok = r.status === 0 && /default\s+true/.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  'config set': ({ bin, fixtureDir, homeDir }) => {
    // With no terminal and no `--yes` it shows the difference and writes nothing.
    const r = run(bin, ['config', 'set', 'rings.ring2_asyncAudits', 'false'], fixtureDir, isolatedEnv(homeDir))
    const ok = r.status === 1 && /ring2_asyncAudits/.test(r.stdout) && /Nothing was written/.test(r.stderr)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  'config unset': ({ bin, fixtureDir, homeDir }) => {
    // The fixture does not set it, so there is nothing to remove and it exits 0.
    const r = run(bin, ['config', 'unset', 'factoryMode'], fixtureDir, isolatedEnv(homeDir))
    const ok = r.status === 0 && /nothing to change/i.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  'council list': ({ bin, fixtureDir, homeDir }) => {
    // Read only: under the scratch `HOME` no proposal is stored, so the command says so and exits 0.
    const r = run(bin, ['council', 'list'], fixtureDir, isolatedEnv(homeDir))
    const ok = r.status === 0 && /no proposals are stored/i.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  upgrade: ({ bin, fixtureDir }) => {
    const r = run(bin, ['upgrade', '--yes'], fixtureDir)
    const ok = r.status === 0 && /already current/i.test(r.stdout)
    return { status: ok ? 'pass' : 'fail', detail: `exit ${r.status}: ${r.stdout.trim()}` }
  },

  doctrine: ({ bin, fixtureDir }) => {
    // The published-tarball resolution shape, for real: the scratch install's
    // own bundled doctrine folder (in the `files` array) is what must resolve —
    // exactly the path the committed AGENTS.md pointer hands every reader.
    // The probe runs against the version already published, so it accepts
    // either layout: the previously published one (spelled in the process's
    // legacy-paths module), or the
    // `vinaya-strict/doctrine/skills/vinaya/SKILL.md` the process folder ships.
    const layouts = [
      LEGACY_PUBLISHED_DOCTRINE_LAYOUT,
      { root: 'vinaya-strict', entry: ['doctrine', 'skills', 'vinaya', 'SKILL.md'] }
    ] as const
    const plain = run(bin, ['doctrine'], fixtureDir)
    const printed = plain.stdout.trim()
    const plainOk =
      plain.status === 0 &&
      isAbsolute(printed) &&
      layouts.some((layout) => printed.endsWith(join(layout.root, ...layout.entry))) &&
      existsSync(printed)
    const json = run(bin, ['doctrine', '--json'], fixtureDir)
    let jsonOk = false
    try {
      const parsed = JSON.parse(json.stdout) as { schema?: number; data?: { root?: string; entry?: string } }
      jsonOk =
        parsed.schema === 1 &&
        typeof parsed.data?.root === 'string' &&
        typeof parsed.data.entry === 'string' &&
        layouts.some((layout) => parsed.data?.entry === join(parsed.data?.root ?? '', ...layout.entry)) &&
        existsSync(parsed.data.entry)
    } catch {
      jsonOk = false
    }
    return {
      status: plainOk && jsonOk ? 'pass' : 'fail',
      detail: `exit ${plain.status}, printed entry exists: ${plainOk}, --json root/entry coherent: ${jsonOk}`
    }
  },

  'vinaya-waiver': ({ bin, fixtureDir }) => {
    // --print-only executes nothing — it prints the `gh` commands a human
    // would run. A real, network-free exercise of the command's whole
    // argument/validation path.
    const r = run(
      programBin(bin, 'vinaya-waiver'),
      ['docs', '1', '--reason', 'verify-published-lifecycle fixture', '--print-only'],
      fixtureDir
    )
    const ok = r.status === 0 && /nothing below was executed/i.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}: ${(r.stdout || r.stderr).trim().split('\n')[0]}`
    }
  },

  'vinaya-commit-msg': ({ bin, fixtureDir }) => {
    // Pure local file validation — reads the message file's first line,
    // never touches the forge. Two invocations, not one: exit 0 alone would
    // also be produced by a command that never actually checked anything, so
    // the real observable is the REJECTION's own text on a bad message,
    // proven alongside acceptance of a good one.
    const goodPath = join(fixtureDir, '.commit-msg-good.txt')
    const badPath = join(fixtureDir, '.commit-msg-bad.txt')
    writeFileSync(goodPath, 'Chore: verify-published-lifecycle commit-msg fixture\n', 'utf-8')
    writeFileSync(badPath, 'not a valid commit message\n', 'utf-8')
    const good = run(programBin(bin, 'vinaya-commit-msg'), [goodPath], fixtureDir)
    const bad = run(programBin(bin, 'vinaya-commit-msg'), [badPath], fixtureDir)
    const rejected = bad.status === 1 && /doesn't match this repo's commit convention/.test(bad.stderr)
    const ok = good.status === 0 && rejected
    return {
      status: ok ? 'pass' : 'fail',
      detail: `good message exit ${good.status}, bad message exit ${bad.status}: ${bad.stderr.trim().split('\n')[0] || bad.stdout.trim()}`
    }
  },

  'new noop-check': ({ bin, fixtureDir }) => {
    // Local scratch write only — `NOOP_CHECK_TARGET` is a real core check id
    // (derived, see its own comment above), so this exercises the real
    // "does this id resolve against the current registry" path, not a
    // fabricated name.
    const r = run(bin, ['new', 'noop-check', NOOP_CHECK_TARGET], fixtureDir)
    const scaffoldPath = join(fixtureDir, 'vinaya', 'checks', `${NOOP_CHECK_TARGET}.ts`)
    const created = existsSync(scaffoldPath)
    const printedReplacement = r.stdout.includes(`"${NOOP_CHECK_TARGET}"`) && /REPLACES the core check/.test(r.stdout)
    const ok = r.status === 0 && created && printedReplacement
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}, scaffold created: ${created}, replacement entry printed: ${printedReplacement}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  'new role': ({ bin, fixtureDir }) => {
    // Local scratch write only — `NEW_ROLE_KEY` is namespaced, so this
    // exercises the additive-scaffold path, not the bare-key OVERRIDE
    // refusal (a different, already-argument-validation-only path).
    const r = run(bin, ['new', 'role', NEW_ROLE_KEY], fixtureDir)
    const scaffoldPath = join(fixtureDir, 'vinaya', 'roles', `${NEW_ROLE_ID}.md`)
    const created = existsSync(scaffoldPath)
    const roleIdSet = created && readFileSync(scaffoldPath, 'utf-8').includes(`role_id: ${NEW_ROLE_ID}`)
    const ok = r.status === 0 && created && roleIdSet
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}, scaffold created: ${created}, role_id set to ${NEW_ROLE_ID}: ${roleIdSet}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  },

  brain: async ({ bin, fixtureDir, homeDir }) => {
    // The shipped Brain, started from the packed tarball: the one installed-server proof `verify-brain-install.ts`
    // runs on its own — a page, an application WebSocket handshake, the browser opener's address, and a bounded stop.
    const proof = await proveInstalledBrain({
      bin,
      cwd: fixtureDir,
      env: isolatedEnv(homeDir),
      scratchDir: join(fixtureDir, '..')
    })
    return { status: proof.ok ? 'pass' : 'fail', detail: proof.detail }
  },

  'vinaya-task-tools-serve': async ({ bin, fixtureDir, homeDir }) => {
    // The MCP lifecycle over stdio: initialize request, initialized
    // notification, tools/list request, then stdin is closed (the client's
    // shutdown signal). The child is killed at a bounded deadline so a server
    // that never exits cannot hang the run. The expected tool names are
    // `TASK_TOOL_NAMES` itself, never a copy.
    const child = spawn(programBin(bin, 'vinaya-task-tools-serve'), [], {
      cwd: fixtureDir,
      env: isolatedEnv(homeDir),
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const closed = collectUntilClosed(child, 20_000)
    const messages = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'verify-published-lifecycle', version: '1' }
        }
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    ]
    child.stdin?.write(messages.map((m) => `${JSON.stringify(m)}\n`).join(''))
    child.stdin?.end()
    const { stdout, timedOut } = await closed

    const replies = new Map<number, { result?: Record<string, unknown> }>()
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as { id?: number; result?: Record<string, unknown> }
        if (typeof parsed.id === 'number') replies.set(parsed.id, parsed)
      } catch {
        // a non-JSON line on stdout is itself a protocol violation — the
        // assertions below fail on the missing replies
      }
    }
    const version = replies.get(1)?.result?.protocolVersion
    const tools = replies.get(2)?.result?.tools
    const listed = Array.isArray(tools) ? tools.map((t) => (t as { name?: unknown }).name).sort() : []
    const expected = [...TASK_TOOL_NAMES].sort()
    const namesMatch = listed.length === expected.length && listed.every((n, i) => n === expected[i])
    const ok = !timedOut && version === '2025-06-18' && namesMatch
    return {
      status: ok ? 'pass' : 'fail',
      detail: ok
        ? `initialize answered protocol ${version}, tools/list named exactly the ${expected.length} task tools`
        : `timed out: ${timedOut}, protocolVersion: ${String(version)}, listed [${listed.join(', ')}] vs expected [${expected.join(', ')}]`
    }
  },

  'vinaya-log-emit': async ({ bin, fixtureDir, homeDir }) => {
    // Records one declared event to the default local folder destination —
    // under `HOME` in the scratch root, with no URL or credential. The
    // declaration is added to the fixture config for this row only.
    const env = isolatedEnv(homeDir)
    const r = await withConfigPatch(
      fixtureDir,
      (config) => {
        const logs = typeof config.logs === 'object' && config.logs !== null ? (config.logs as object) : {}
        config.logs = { ...logs, events: { [LOG_PROBE_EVENT]: { fields: LOG_PROBE_FIELDS } } }
      },
      () =>
        run(
          programBin(bin, 'vinaya-log-emit'),
          [LOG_PROBE_EVENT, '--json', JSON.stringify({ note: 'lifecycle' })],
          fixtureDir,
          env
        )
    )
    const ok = r.status === 0 && r.stdout.includes(LOG_PROBE_EVENT) && /folder/.test(r.stdout)
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}: ${(r.stdout.trim() || r.stderr.trim()).slice(0, 200)}`
    }
  },

  'vinaya-sync': ({ bin, fixtureDir, homeDir }) => {
    // Reads the folder `log emit` just wrote into the local cache under the
    // scratch `HOME`. Run after `log emit` (see `RUN_ORDER`); at least one
    // stored row proves it read an event rather than an empty folder.
    const r = run(programBin(bin, 'vinaya-sync'), [], fixtureDir, isolatedEnv(homeDir))
    const stored = Number(/Rows stored:\s*(\d+)/.exec(r.stdout)?.[1] ?? Number.NaN)
    const ok = r.status === 0 && stored >= 1
    return {
      status: ok ? 'pass' : 'fail',
      detail: `exit ${r.status}, rows stored: ${Number.isNaN(stored) ? 'n/a' : stored}${ok ? '' : ` — ${(r.stderr.trim() || r.stdout.trim()).slice(0, 200)}`}`
    }
  }
}

/**
 * `archive tranche` reaches the live Milestone/Issue API UNCONDITIONALLY —
 * there is no dry-run path that skips the forge (the reason `archive` above
 * stays an EXEMPTIONS-only entry). A real exercise therefore means real
 * GitHub objects, not the network/credential-free `fixtureDir` every
 * EXERCISES entry above stays inside (§11) — so, like `init`/`eject` below,
 * this runs inline in `main()` rather than through the generic map: it needs
 * its own scratch git directory carrying a real `origin` remote (a plain
 * git-config trick — `detectGitRepo` only ever reads that string, never
 * dials it, so no clone is needed) and its own create → run → verify →
 * cleanup sequence, against THIS checkout's own repo (`hostRepo`,
 * derived by `hostRepoFlag`) rather than a hand-maintained one, so a fork exercises
 * itself instead of reaching upstream.
 *
 * It needs a GitHub login, so it asks first whether one exists and, with none,
 * starts nothing further and reports `not-run`. Only existence is asked: a
 * login GitHub refuses fails at the first write. `gh auth token` prints the
 * token, so its exit status is the only thing read from it. `runCommand` starts
 * the login question, every `gh` call and the program under test, so a test can
 * stand in for them.
 *
 * Every object created here — label, Issue, Milestone — is removed in the
 * `finally` below on every path, including a throw, matching the brief's own
 * stop condition: a stray OPEN Milestone left behind on a failure path would
 * be worse than the coverage gap this closes. The Milestone in particular is
 * asserted closed twice: once from the command's own stdout, once from an
 * independent re-read — proof the write actually reached the forge,
 * not merely that the command printed a success-shaped line.
 */
export async function exerciseArchiveTranche(bin: string, runCommand: typeof run = run): Promise<Outcome> {
  if (runCommand('gh', ['auth', 'token', '--hostname', 'github.com'], CLI_PKG_DIR).status !== 0) {
    return {
      status: 'not-run',
      detail:
        'not run — no GitHub login on this computer, and this exercise creates a label, a Milestone and an Issue on GitHub'
    }
  }
  const hostRepo = hostRepoFlag()
  const slug = `vlt-${Date.now().toString(36)}${process.pid.toString(36)}`
  const label = trancheLabel(slug)
  const scratchDir = mkdtempSync(join(tmpdir(), 'vinaya-verify-archive-tranche-'))
  git(scratchDir, ['init', '-q', '-b', 'main'])
  git(scratchDir, ['remote', 'add', 'origin', `https://github.com/${hostRepo}.git`])

  // Every `gh` call carries the environment of whoever runs the script: this is no trial with a login of its own.
  const gh = (args: string[]): RunResult => runCommand('gh', args, scratchDir, process.env)
  const tracker = resolveTracker(hostRepo, {
    env: {},
    runner: (args) => {
      const ran = gh(args)
      if (ran.status !== 0) {
        const said = ran.stderr.trim() || ran.stdout.trim()
        throw Object.assign(new Error(`gh ${args.join(' ')} failed: ${said}`), {
          stderr: ran.stderr,
          stdout: ran.stdout
        })
      }
      return ran.stdout
    }
  })

  let issueNumber: number | null = null
  let milestone: Group | null = null
  try {
    await tracker.ensureLabel({
      name: label,
      color: 'ededed',
      description: 'Scratch — verify-published-lifecycle archive-tranche exercise; deleted by the same run.'
    })
    milestone = await tracker.createGroup({ title: slug })
    const created = await tracker.createTask({
      title: `Scratch — ${slug}`,
      body: "Scratch Issue created and closed by verify-published-lifecycle.ts's archive-tranche exercise — deleted by the same run. Safe to ignore if seen outside one.",
      labels: [label]
    })
    issueNumber = Number(created.ref)
    await tracker.updateTask(created.ref, { state: 'closed' })

    // GitHub's list by label can lag a few seconds behind a create that just
    // happened, and `runArchiveTranche` asks exactly that. Observed directly
    // while building this exercise: an immediate run reported "no tranche
    // found" against an Issue that demonstrably carried the label a moment
    // later. Poll the same list until it catches up, rather than let that lag
    // read as a regression in `archive tranche`. A list that cannot be read
    // ends the wait: the command under test then says what it finds.
    for (let attempt = 0; attempt < 5; attempt++) {
      const indexed = await tracker.listTasks({ labels: [label], state: 'all', limit: 200 }).catch(() => null)
      if (indexed === null || indexed.length > 0) break
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }

    const r = runCommand(programBin(bin, 'vinaya-archive'), ['tranche', slug, '--yes'], scratchDir)
    const claimsClosed = new RegExp(`closed \\(Milestone #${milestone.ref}\\)`).test(r.stdout)

    // A read that fails confirms nothing.
    const closedForReal = await tracker.getGroup(milestone.ref).then(
      (read) => read?.state === 'closed',
      () => false
    )

    const ok = r.status === 0 && claimsClosed && closedForReal
    return {
      status: ok ? 'pass' : 'fail',
      detail: ok
        ? `exit ${r.status}, real Milestone #${milestone.ref} created then closed via \`archive tranche ${slug} --yes\` against ${hostRepo}, confirmed closed via an independent re-read`
        : `exit ${r.status}, stdout claims closed: ${claimsClosed}, the re-read confirms closed: ${closedForReal} — ${(r.stdout.trim() || r.stderr.trim()).slice(0, 200)}`
    }
  } catch (err) {
    return {
      status: 'fail',
      detail: `archive-tranche exercise did not complete: ${err instanceof Error ? err.message : String(err)}`
    }
  } finally {
    // A removal that fails stops none of the others.
    if (milestone !== null) await tracker.deleteGroup(milestone.ref).catch(() => {})
    if (issueNumber !== null) removeTask(hostRepo, String(issueNumber), gh)
    removeLabel(hostRepo, label, gh)
    rmSync(scratchDir, { recursive: true, force: true })
  }
}

// `init` and `eject` are exercised inline in `main()` (init gates every other
// exercise; eject drives the Part 4 byte-identity proof) rather than through
// the generic `EXERCISES` map — still real, still asserted, just not routed
// through the loop. `archive tranche` joins them for a different reason (see
// `exerciseArchiveTranche` above): it is the only exercise that reaches a
// real forge repo instead of the isolated `fixtureDir`. Named here purely so
// `coverageCheck` sees all three as covered.
export const HANDLED_INLINE = new Set(['init', 'eject', 'vinaya-archive tranche'])

/**
 * The order `main` runs the generic exercises in, after `init` (run
 * separately, because it gates every other exercise) and before the inline
 * `vinaya-archive tranche` and `eject`. An exercise that is not listed here is never
 * run: `formatRunReport` names it after a run, and the coverage test
 * reports it before any run. `vinaya-task-tools-serve`
 * need no other row; `vinaya-sync` must follow `vinaya-log-emit`, whose folder
 * it reads.
 */
export const RUN_ORDER = [
  'help',
  'version',
  'init product',
  'vinaya-check',
  'new check',
  'new noop-check',
  'new role',
  'vinaya-pr create',
  'vinaya-pr edit',
  'vinaya-pr-report',
  'vinaya-task-tools-serve',
  'brain',
  'vinaya-log-emit',
  'vinaya-sync',
  'config list',
  'config get',
  'config set',
  'config unset',
  'doctor',
  'stats',
  'findings',
  'council list',
  'council send',
  'lessons list',
  'upgrade',
  'doctrine',
  'vinaya-commit-msg',
  'vinaya-waiver'
] as const

export type RegistryEntry = { name: string; status: string }

/**
 * The shipped commands that have no exercise, no inline handling and no
 * exemption. Pure over the registry passed in (default: the current one), so
 * a test can hand it a synthetic shipped command.
 */
export function uncoveredShippedCommands(registry: readonly RegistryEntry[] = COMMANDS): string[] {
  return [...registry.filter((c) => c.status === 'shipped').map((c) => c.name), ...programNames()].filter(
    (name) => !(name in EXERCISES) && !(name in EXEMPTIONS) && !HANDLED_INLINE.has(name)
  )
}

/**
 * What the run covers beside the shipped commands: each program's `bin` in the process's program table, written
 * with the arguments it starts with when it stands for a command's sub-command (`vinaya-pr create`).
 */
export function programNames(): string[] {
  const names: string[] = []
  for (const program of PROGRAMS.values()) {
    const forms = program.commands.length === 0 ? [[]] : program.commands.map((c) => [...c.argv])
    for (const argv of forms) {
      const name = [program.bin, ...argv].join(' ')
      if (!names.includes(name)) names.push(name)
    }
  }
  return names
}

/** Every name this script gives an exercise, an exemption or inline handling — for the stale-key check. */
export function declaredCommandNames(): string[] {
  return [...Object.keys(EXERCISES), ...Object.keys(EXEMPTIONS), ...HANDLED_INLINE]
}

function coverageCheck(): void {
  const missing = uncoveredShippedCommands()
  if (missing.length > 0) {
    throw new Error(
      `coverage gap: ${missing.map((n) => `"${n}"`).join(', ')} — shipped in the current COMMANDS registry ` +
        'but has neither an exercise nor a stated exemption in this script. Add one before running.'
    )
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  coverageCheck()

  const keep = process.argv.includes('--keep')
  const localPack = process.argv.includes('--local-pack')
  const root = mkdtempSync(join(tmpdir(), 'vinaya-verify-'))

  try {
    assertOutsideWorkspace(root)

    const installDir = join(root, 'install')
    const fixtureDir = join(root, 'fixture')
    mkdirSync(installDir, { recursive: true })
    mkdirSync(fixtureDir, { recursive: true })

    // The registry spec by default; under --local-pack, a tarball of this
    // working tree. The TARBALL lands in the scratch root, never in the repo —
    // but the pack OPERATION is not repo-free: npm runs `prepack` with `cwd`
    // at the package, so build + bundle-doctrine write `apps/cli/dist/` and
    // `apps/cli/vinaya-strict/` into the working tree. Both are gitignored, so this
    // leaves no dirtiness; it does mean two concurrent `--local-pack` runs
    // race on those shared build outputs, while the scratch root itself is
    // per-run unique. Running `prepack` is the point: the tarball is then the
    // exact artifact `npm publish` would ship from this tree.
    let installSource = PACKAGE_SPEC
    if (localPack) {
      process.stdout.write(`--local-pack: packing ${CLI_PKG_DIR} (prepack: build + bundle-doctrine)…\n`)
      const packStdout = execFileSync('npm', ['pack', '--pack-destination', root], {
        cwd: CLI_PKG_DIR,
        encoding: 'utf8'
      }).trim()
      const tarball = packStdout.split('\n').at(-1) ?? ''
      if (!tarball.endsWith('.tgz')) throw new Error(`npm pack did not report a tarball filename (got: "${tarball}")`)
      installSource = join(root, tarball)
      // `expectedVersion` already holds this package's version — both modes
      // now read it from the same `package.json`, so there is nothing to
      // re-derive here and no way for the two to drift apart.
      specLabel = `local pack ${tarball} (working tree, v${expectedVersion})`
    }

    process.stdout.write(`Installing ${specLabel} into ${installDir}…\n`)
    execFileSync('npm', ['init', '-y', '--silent'], { cwd: installDir, stdio: 'ignore' })
    execFileSync('npm', ['install', installSource, '--no-audit', '--no-fund', '--silent'], {
      cwd: installDir,
      stdio: 'inherit'
    })
    const bin = join(installDir, 'node_modules', '.bin', 'vinaya')
    if (!existsSync(bin)) throw new Error(`npm install succeeded but ${bin} was not produced.`)

    git(fixtureDir, ['init', '-q', '-b', 'main'])
    git(fixtureDir, ['config', 'user.email', 'verify-published-lifecycle@example.com'])
    git(fixtureDir, ['config', 'user.name', 'verify-published-lifecycle'])
    writeFileSync(join(fixtureDir, 'README.md'), '# verify-published-lifecycle fixture\n')
    git(fixtureDir, ['add', 'README.md'])
    git(fixtureDir, ['commit', '-q', '-m', 'Chore: initial commit'])
    // No `origin` remote is ever added (§11) — the whole run stays credential-free.

    // Home of the offline-state exercises — inside the scratch root, so their
    // runtime folder, log folder and cache never touch the machine's own.
    const homeDir = join(root, 'home')
    mkdirSync(homeDir, { recursive: true })
    const ctx: Ctx = { bin, fixtureDir, homeDir }
    const results = new Map<string, Outcome>()

    // Part 4's byte-identity proof: snapshot BEFORE `init` runs, diff against
    // the snapshot taken AFTER `eject` — must be empty (init → eject round-trips
    // the fixture to its exact pre-init state).
    const preSnapshot = snapshot(fixtureDir)

    // `init` must write its CORE artifacts for every downstream exercise
    // (config/hooks it seeds) to be meaningful — `.vinaya/doc-owners` alone
    // missing is the known, tracked gap and must not block the rest of the run.
    // Predicted against the pristine fixture — BEFORE `init` writes anything.
    // See `hookInstalledIn`: resolving after the fact would let a regression
    // to raw `.git/hooks` supply the very condition that makes the resolver
    // endorse it.
    expectedHookDir = resolveHookDir(fixtureDir)

    const initOutcome = await EXERCISES.init?.(ctx)
    const coreArtifacts = deriveCoreInitArtifacts(fixtureDir)
    const coreArtifactsOk =
      coreArtifacts.length > 0 &&
      coreArtifacts.every((p) => existsSync(join(fixtureDir, p))) &&
      hookInstalledIn(fixtureDir, expectedHookDir)
    if (!initOutcome || !coreArtifactsOk) {
      throw new Error(
        `\`vinaya init\` did not write its core artifacts against the published artifact — cannot proceed: ${initOutcome?.detail}`
      )
    }
    results.set('init', initOutcome)

    for (const name of RUN_ORDER) {
      const exercise = EXERCISES[name]
      if (!exercise) continue
      results.set(name, await exercise(ctx))
    }

    // Reaches the real forge (`hostRepo`), not `fixtureDir` — see
    // `exerciseArchiveTranche` for why it runs here instead of through the
    // generic loop above.
    results.set('vinaya-archive tranche', await exerciseArchiveTranche(bin))

    for (const [name, reason] of Object.entries(EXEMPTIONS)) {
      results.set(name, { status: 'pass', detail: `EXEMPT — ${reason}` })
    }

    const ejectRun = run(bin, ['eject', '--yes'], fixtureDir)
    const ejectedCleanly = ejectRun.status === 0 && /Vinaya ejected/i.test(ejectRun.stdout)
    const postSnapshot = snapshot(fixtureDir)
    for (const p of SCRATCH_FIXTURE_PATHS) postSnapshot.delete(p)
    const diff = diffSnapshots(preSnapshot, postSnapshot)
    const byteIdentical = diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0
    results.set('eject', {
      status: ejectedCleanly && byteIdentical ? 'pass' : 'fail',
      detail: byteIdentical
        ? `exit ${ejectRun.status}, byte-identical to pre-init snapshot`
        : `exit ${ejectRun.status}, snapshot diff — added: [${diff.added.join(', ')}], removed: [${diff.removed.join(', ')}], changed: [${diff.changed.join(', ')}]`
    })

    process.stdout.write(formatRunReport(results, specLabel))
    process.exitCode = runPassed(results) ? 0 : 1
  } finally {
    if (keep) {
      process.stdout.write(`--keep: leaving scratch directory at ${root}\n`)
    } else {
      rmSync(root, { recursive: true, force: true })
    }
  }
}

/**
 * One row for each result that decides the run: the shipped commands and every
 * program beside them, then any other result recorded. A name with no result is
 * a failed row, so a key that exists but is missing from the run order cannot
 * pass without ever executing.
 */
function reportRows(results: ReadonlyMap<string, Outcome>): Array<{ name: string } & Outcome> {
  const shipped = COMMANDS.filter((c) => c.status === 'shipped').map((c) => c.name)
  return [...new Set([...shipped, ...programNames(), ...results.keys()])].map((name) => ({
    name,
    ...(results.get(name) ?? { status: 'fail' as const, detail: 'no result — this run never exercised it' })
  }))
}

const REPORT_MARKS: Record<Outcome['status'], string> = { pass: '✓', fail: '✗', 'not-run': '–' }

export function formatRunReport(results: ReadonlyMap<string, Outcome>, label: string): string {
  const rows = reportRows(results)
  const width = Math.max(...rows.map((r) => r.name.length))
  const count = (status: Outcome['status']) => rows.filter((r) => r.status === status).length
  const lines = rows.map((r) => `${REPORT_MARKS[r.status]} ${r.name.padEnd(width)} ${r.detail}`)
  return (
    `\nvinaya verify-published-lifecycle — against ${label}\n\n${lines.join('\n')}\n\n` +
    `${rows.length} commands and programs (${count('pass')} pass, ${count('fail')} fail, ${count('not-run')} not run)\n`
  )
}

/** Whether the run passes: no row of the report is a failed one. */
export function runPassed(results: ReadonlyMap<string, Outcome>): boolean {
  return reportRows(results).every((r) => r.status !== 'fail')
}

// Runs only when the file is executed directly — the coverage test imports it
// for its declarations, its report and its archive exercise, and an import must install
// nothing, pack nothing and call neither git nor the forge.
if (import.meta.main) {
  main().catch((err) => {
    console.error(`verify-published-lifecycle: ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 1
  })
}
