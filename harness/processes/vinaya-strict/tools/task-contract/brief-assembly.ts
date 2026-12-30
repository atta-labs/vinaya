/**
 * Brief assembly — the forge/tree shim over the process package's pure
 * `renderBrief`, extracted out of `commands/brief.ts` so a
 * second caller (`dispatchTask`) can render the exact same brief without a
 * second copy of this assembly. `briefRenderCommand`
 * itself is now argv-parsing plus this one call — see that file.
 *
 * Dispatch-gate assembly mirrors `checks/bin/check-dispatch-readiness.ts`
 * (same `resolveEdge`/`fetchForgeFacts`/`checkDispatchReadiness` composition)
 * rather than a fourth copy of that logic — `edge-resolve.ts`'s own doc
 * comment already records three such copies disagreeing before consolidation.
 */

import { parseIssueDocumentation, type IssueDocumentation } from '@harness/kernel/issue-documentation.js'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildConsumersOf, type PackageManifest } from './consumer-enumeration'
import {
  boundaryPinnedFiles,
  globCoversPath,
  checkIssueRationale,
  checkPremisesHold,
  isTaskIssueLabelSet,
  isVibeSingleIssue,
  parseIssueParts,
  parseIssuePremises,
  checkDecisionsText,
  parseIssueStopConditions,
  parseIssueSurface,
  parseIssueTestPlan,
  surfaceEntryResolves,
  type IssuePart,
  type IssueSurface,
  type IssueTestPlan
} from './issue-validation'
import {
  DEFAULT_STEP0_INSTALL,
  parseRationaleFields,
  renderBrief,
  type BriefFacts,
  type LocalGateCommands,
  type SurfaceFileFact
} from './brief-render'
import { fetchForgeFacts } from './forge/fetch-forge-facts'
import { readOpenIssuesByLabel, type OpenIssuesRead } from './forge/fetch-open-issues'
import { isGitHubConnectionFailure } from '../../loops/dev-review/driver/round-assess'
import { withoutSummary } from './issue-sections'
import { objectivesOf } from './objectives'
import { trancheLabel } from './forge/labels'
import { projectsFromBody, TITLE_PATTERN } from './forge/list-tasks'
import type { Task } from './tranche-types'
import {
  checkDispatchReadiness,
  type DispatchBlocker,
  type DispatchConflictsWithFact,
  type DispatchDependsOnFact,
  type DispatchGateInput,
  type DispatchPriorTrancheFact,
  type DispatchBlockerClass,
  type DispatchResult
} from '../dispatch-gate'
import { classifyEdge, parseRationaleDeps } from './forge/parse-rationale-deps'
import { createForgeSource } from '../sources/forge-adapter.js'
import { type ForgeRunner, ghRunner, readIssueComments } from '@harness/kernel/adapters/code-host/github/forge-read.js'
import {
  describeRecordChange,
  judgePlanReviewRecord,
  newestPlanReviewRecord,
  type AcceptedChange,
  type IssueText,
  type RecordComment
} from '../plan-review/record'
import { PLAN_REVIEW_QUESTION_VERSION } from '../plan-review/result'
import {
  dependsOnFactFromEdge,
  type EdgeFactsSubset,
  type EdgeTaskRef,
  readOutsideInFlight,
  resolveDraftEdge,
  resolveEdge
} from '../edge-resolve.js'
import {
  loadConfig,
  loadConfigChecked,
  resolveGateCutovers,
  resolveTrustedPrincipals
} from '../../integration/config/compose.js'
import { coreCheckRegistry } from '../../checks/registry'
import { resolveChecks } from '@harness/kernel/gates/checks/resolver'
import { briefCliInvocation } from '../own-version.js'
import { cliPackageRoot } from '../../../../../apps/cli/src/lib/package-root.js'
import { detectVendoredVinaya } from '../self-host.js'
import { BUNDLED_DOCTRINE_DIR, DOCTRINE_TREE, doctrineSource } from '../doctrine/doctrine-map'

const DOC_OWNERS_PATH = '.vinaya/doc-owners'
/** The workspace member that owns the unabridged gate derivations a brief may name, and the name it must declare for this repository to be the one that owns them. */
const PROCESS_PACKAGE_DIR = 'harness/processes/vinaya-strict'
const PROCESS_PACKAGE_NAME = '@attalabs/process-vinaya'
const PACKAGE_ROOT = cliPackageRoot()
const BRIEF_TEMPLATE_SOURCE = doctrineSource('templates/brief-template.md')
const PACKAGED_TEMPLATE_PATH = join(PACKAGE_ROOT, BUNDLED_DOCTRINE_DIR, BRIEF_TEMPLATE_SOURCE)
const TEMPLATE_PATH = existsSync(PACKAGED_TEMPLATE_PATH)
  ? PACKAGED_TEMPLATE_PATH
  : join(PACKAGE_ROOT, '..', '..', DOCTRINE_TREE, BRIEF_TEMPLATE_SOURCE)

/**
 * The two command facts every rendered brief needs about the repository it is
 * rendered for: how that repository invokes the CLI, and which unabridged
 * gate derivations it ships itself. Both are `renderBrief` inputs rather than
 * anything it detects — that module reads no filesystem — and both are
 * derived here, once, for the two `assembleAndRenderBrief*` entry points.
 *
 * The invocation reuses `briefCliInvocation`, i.e. the SAME vendored-CLI
 * detection the generated hooks and workflows make their own choice with, so a
 * brief and a hook in one repository never disagree about how the CLI is
 * reached.
 *
 * A local gate program is named only when this repository is identified, by
 * PACKAGE NAME, as one that owns that derivation: the CLI itself is vendored
 * here (`detectVendoredVinaya`, which matches on `@attalabs/vinaya`), the
 * process package member declares `@attalabs/process-vinaya`, and the bin file
 * is present. The file's presence alone is deliberately not enough — a brief
 * names these to a Developer as commands to run with `bun`, and directory
 * shape is not identity: any repository (a fork, a single contributed commit)
 * carrying a file at that path would otherwise have it named as this
 * package's own derivation. `self-host.ts`'s `resolveAuthorRepoSourceEntry`
 * added the same package-name check to the same class of inference after a
 * security review, and this surface must not reintroduce the shape-only form.
 * A repository that identifies as neither gets `null` and a brief naming only
 * the shipped checks, which is exactly right for it.
 */
export function repoBriefCommandFacts(repoRoot: string): {
  cliInvocation: string
  localGateCommands: LocalGateCommands
} {
  const vendored = detectVendoredVinaya(repoRoot)
  const processPackageName = readJson(join(repoRoot, PROCESS_PACKAGE_DIR, 'package.json')).name
  const ownsProcessPackage =
    vendored !== null && typeof processPackageName === 'string' && processPackageName === PROCESS_PACKAGE_NAME
  const program = (rel: string): string | null =>
    ownsProcessPackage && existsSync(join(repoRoot, rel)) ? `bun ${rel}` : null
  return {
    cliInvocation: briefCliInvocation(vendored, repoRoot),
    localGateCommands: {
      install: step0InstallCommand(repoRoot),
      dispatchReadiness: program('harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts'),
      docCoverage: program('harness/processes/vinaya-strict/checks/standalone/verify-docs.ts')
    }
  }
}

/**
 * Step 0's dependency install for the repository at `repoRoot`, read from the
 * lockfile it commits: Bun's for a `bun.lock` or `bun.lockb`, then npm's,
 * pnpm's and Yarn's for theirs. A repository with no lockfile gets the Bun
 * install, as before. A repository with no `package.json` at its root has
 * nothing to install, which is `null`.
 */
export function step0InstallCommand(repoRoot: string): string | null {
  const has = (file: string): boolean => existsSync(join(repoRoot, file))
  if (!has('package.json')) return null
  if (has('bun.lock') || has('bun.lockb')) return DEFAULT_STEP0_INSTALL
  if (has('package-lock.json')) return 'npm ci'
  if (has('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile'
  if (has('yarn.lock')) return 'yarn install --frozen-lockfile'
  return DEFAULT_STEP0_INSTALL
}

/**
 * The names of the registered checks: the core checks merged with the checks
 * the repository's configuration registers — the same resolution the Issue
 * write gate applies, so a decision the gate accepts is carried into the brief.
 */
export function registeredCheckNames(): string[] {
  const loaded = loadConfigChecked()
  const configChecks = loaded.ok ? loaded.config?.checks : undefined
  return resolveChecks(coreCheckRegistry(), configChecks).resolved.map((rc) => rc.spec.name)
}

/** This checkout's git toplevel — the anchor every path in `repoBriefCommandFacts` resolves against. Falls back to the process cwd when `git` cannot answer, the same degradation `git()` itself takes. */
function repoRootOrCwd(): string {
  return git(['rev-parse', '--show-toplevel']) || process.cwd()
}

function git(args: string[]): string {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

/** Same shape `checks/bin/check-dispatch-readiness.ts` uses — kept local rather than a fourth copy of `resolveEdge`'s own two prior consolidations. */
function resolveRepo(): { owner: string; repo: string } | null {
  const fromEnv = process.env.VINAYA_REPO
  if (fromEnv) {
    const m = fromEnv.match(/^([^/]+)\/(.+)$/)
    if (m?.[1] && m[2]) return { owner: m[1], repo: m[2] }
  }
  const url = git(['remote', 'get-url', 'origin'])
  const ssh = url.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/)
  if (ssh?.[1] && ssh[2]) return { owner: ssh[1], repo: ssh[2] }
  const https = url.match(/^https?:\/\/(?:[^@]+@)?github\.com\/([^/]+)\/(.+?)(?:\.git)?\/?$/)
  if (https?.[1] && https[2]) return { owner: https[1], repo: https[2] }
  return null
}

/**
 * Whether this checkout has enough infra to attempt a brief_render at all,
 * and — when it does not — WHY (O3): a plan-time pass must never be printed
 * for a render that never ran, so the caller reports the reason instead of
 * silently claiming success.
 *
 * The three preconditions the render itself needs, checked here in the SAME
 * terms dispatch resolves them:
 *
 *  1. **The brief template is on disk at `TEMPLATE_PATH`** — the exact,
 *     packaged-first path `assembleAndRenderBrief`/`assembleAndRenderBriefForIssue`
 *     read (`PACKAGED_TEMPLATE_PATH`, the copy an install ships, then the
 *     workspace fallback), never the workspace-only copy only Vinaya's own
 *     repository carries. Checking the workspace copy was the O1 bug: an
 *     adopter that installs Vinaya from the registry has the packaged template
 *     dispatch renders from but no `harness/processes/vinaya-strict/` of its own, so this gate
 *     switched itself off and printed a pass for an Issue `task run` then
 *     refused at brief_render.
 *  2. **The owner/repo resolves** (`VINAYA_REPO`, or a GitHub `origin` remote) —
 *     the render reads the forge under that identity.
 *  3. **A git work tree** — the render shells out to `git ls-files`/`git
 *     rev-parse` to build the surface map and pin the revision; outside a work
 *     tree there is nothing to render from.
 *
 * `{ ok: false }` means the pre-write brief-render gate
 * (`forge-write.ts`'s `validateRenderedBriefForIssue`) does not run — but the
 * caller now surfaces `reason` rather than treating the miss as a pass. A real
 * `vinaya` invocation inside a cloned repo has all three, so this degrades
 * only a genuine edge case (an Issue write attempted outside any real
 * checkout, or a repo whose remote cannot be resolved), never the normal path,
 * and it is checked BEFORE the render's own dispatch-readiness/missing-section
 * checks run, so a real checkout still gets the full, fail-closed gate.
 */
export type BriefRenderability = { ok: true } | { ok: false; reason: string }

export function canRenderBriefFromHere(): BriefRenderability {
  if (!existsSync(TEMPLATE_PATH)) {
    return { ok: false, reason: `the brief template is not on disk at \`${TEMPLATE_PATH}\`` }
  }
  if (resolveRepo() === null) {
    return {
      ok: false,
      reason:
        'the owner/repo could not be resolved (set `VINAYA_REPO=owner/repo`, or confirm `git remote get-url origin`)'
    }
  }
  if (git(['rev-parse', '--is-inside-work-tree']) !== 'true') {
    return {
      ok: false,
      reason: 'not inside a git work tree (the render reads `git ls-files` to build the surface map)'
    }
  }
  return { ok: true }
}

async function resolveToken(): Promise<string | null> {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN
  try {
    return (
      execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
    )
  } catch {
    return null
  }
}

/**
 * What rendering a tranche task's brief reads from the forge: the tranche's
 * tasks, its open labeled Issues, and each task's merge facts. The render
 * reads nothing else from the forge, so a caller handing these in renders the
 * same brief from Issues it already holds.
 */
export type TrancheForgeReads = {
  /** The tranche's tasks, derived from its labeled Issues; throws when the forge cannot be read. */
  tranche: (slug: string) => Promise<{ tasks: Task[] }>
  /** The tranche's open labeled Issues, or the reason the read failed. */
  openIssues: (slug: string) => Promise<OpenIssuesRead>
  /** Each task's merge facts, keyed by task id. */
  taskFacts: (slug: string, tasks: EdgeTaskRef[]) => Promise<Map<string, EdgeFactsSubset>>
}

/** The waits before the second, third and fourth attempt of a read that got no answer. */
const UNANSWERED_READ_WAITS_MS = [2_000, 5_000, 15_000] as const

/** `TrancheForgeReads` with the merge facts' own word that no answer came still on them. */
export type RepeatableForgeReads = Pick<TrancheForgeReads, 'tranche' | 'openIssues'> & {
  taskFacts: (slug: string, tasks: EdgeTaskRef[]) => Promise<{ facts: Map<string, EdgeFactsSubset>; noResponse?: true }>
}

/**
 * One read, made again after two, five and fifteen seconds while it gets no
 * answer because the connection to the code host failed. An answer is returned
 * or thrown as it is, and the fourth attempt's outcome is final. `unanswered`
 * names a returned value that says no answer came. For a read only: a write is
 * never handed to this.
 */
export async function repeatUnanswered<T>(
  read: () => Promise<T>,
  wait: (ms: number) => Promise<void> = pause,
  unanswered: (value: T) => boolean = () => false
): Promise<T> {
  for (const ms of UNANSWERED_READ_WAITS_MS) {
    try {
      const value = await read()
      if (!unanswered(value)) return value
    } catch (err) {
      if (!isGitHubConnectionFailure(err)) throw err
    }
    await wait(ms)
  }
  return read()
}

/** `repeatUnanswered` for a read that blocks and throws when it gets no answer. */
export function repeatUnansweredSync<T>(read: () => T, wait: (ms: number) => void = pauseMs): T {
  for (const ms of UNANSWERED_READ_WAITS_MS) {
    try {
      return read()
    } catch (err) {
      if (!isGitHubConnectionFailure(err)) throw err
    }
    wait(ms)
  }
  return read()
}

/**
 * The same three reads, each repeated by `repeatUnanswered`. The tranche read
 * throws, so its failure is judged from the error; the other two return a value
 * that says no answer came.
 */
export function repeatUnansweredReads(
  reads: RepeatableForgeReads,
  wait: (ms: number) => Promise<void>
): RepeatableForgeReads {
  return {
    tranche: (slug) => repeatUnanswered(() => reads.tranche(slug), wait),
    openIssues: (slug) =>
      repeatUnanswered(
        () => reads.openIssues(slug),
        wait,
        (read) => !read.ok && read.noResponse === true
      ),
    taskFacts: (slug, tasks) =>
      repeatUnanswered(
        () => reads.taskFacts(slug, tasks),
        wait,
        (read) => read.noResponse === true
      )
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** The forge reads of the repository `repo`, through the forge's own API, repeating an unanswered one. */
export function forgeReadsOf(
  repo: { owner: string; repo: string },
  wait: (ms: number) => Promise<void> = pause
): TrancheForgeReads {
  const source = createForgeSource({ owner: repo.owner, repo: repo.repo })
  const reads = repeatUnansweredReads(
    {
      tranche: (slug) => source.getTranche(slug),
      openIssues: async (slug) => {
        const token = (await resolveToken()) ?? ''
        return readOpenIssuesByLabel([slug], repo.owner, repo.repo, token)
      },
      taskFacts: (slug, tasks) => fetchForgeFacts({ owner: repo.owner, repo: repo.repo, tranche: slug, tasks })
    },
    wait
  )
  return {
    tranche: reads.tranche,
    openIssues: reads.openIssues,
    taskFacts: async (slug, tasks) => (await reads.taskFacts(slug, tasks)).facts
  }
}

/** `git ls-files -- <glob>`, one call per glob so an empty result names ITS OWN glob, not the whole batch. */
export function expandGlob(glob: string): string[] {
  const out = git(['ls-files', '--', glob])
  return out
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * `git ls-files` — every tracked path in the repository, the snapshot
 * `resolveBoundaryPaths` resolves a Boundary token against. Exported so a
 * caller outside the render path (the file-collision gate in
 * `forge-write.ts`) resolves pinned-file tokens through exactly the same
 * snapshot and the same resolver the renderer itself uses, rather than a
 * second listing of its own.
 */
export function listTrackedFiles(): string[] {
  return git(['ls-files'])
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
}

export function sha256OfFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * `git ls-remote --symref origin HEAD` — the remote's default branch name
 * and the sha it currently points at, in one network round trip that
 * touches no local ref (no `git fetch`). `null` when the remote cannot be
 * reached (offline) — `assembleAndRenderBrief` refuses preparation rather
 * than rendering from a checkout of unknown freshness (Stop condition:
 * "The remote default branch cannot be
 * resolved — refuse preparation").
 */
export function resolveRemoteDefaultBranch(cwd?: string): { branch: string; sha: string } | null {
  let out: string
  try {
    out = execFileSync('git', ['ls-remote', '--symref', 'origin', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  } catch {
    return null
  }
  const lines = out.split('\n')
  const symrefLine = lines.find((l) => l.startsWith('ref:'))
  const shaLine = lines.find((l) => !l.startsWith('ref:') && /\tHEAD$/.test(l))
  const branch = symrefLine ? /^ref:\s*refs\/heads\/(\S+)/.exec(symrefLine)?.[1] : undefined
  const sha = shaLine?.split('\t')[0]
  return branch && sha ? { branch, sha } : null
}

/**
 * A frozen brief always states the revision its facts were read at
 * — the first of the two guarantees:
 * `headSha` must equal the remote default branch's current tip, "compare
 * HEAD to the fetched remote default branch" per the Boundary. `resolveRemote`
 * is injected so this is testable against a fixture repo with no real
 * network dependency. Returns a `missing`-shaped reason, never throws — the
 * caller decides what a non-empty return means.
 */
/**
 * The refusal both the fast-forward step and the staleness check share when
 * the remote cannot be reached — refusing rather than rendering from a
 * checkout of unknown freshness (O3: "when the remote cannot be reached,
 * preparation refuses as today"). One string so the two never drift.
 */
const OFFLINE_REFUSAL =
  'the remote default branch could not be resolved (`git ls-remote origin HEAD` failed — offline?) — refusing rather than rendering from a checkout of unknown freshness.'

export function checkStaleAgainstRemote(
  headSha: string,
  resolveRemote: () => { branch: string; sha: string } | null = resolveRemoteDefaultBranch
): string[] {
  const remote = resolveRemote()
  if (!remote) {
    return [OFFLINE_REFUSAL]
  }
  if (headSha !== remote.sha) {
    return [
      `checkout HEAD \`${headSha}\` is behind the remote default branch \`${remote.branch}\` at \`${remote.sha}\` — fetch and update before preparing a brief.`
    ]
  }
  return []
}

/**
 * O1/O2/O3 — the fast-forward step both brief-preparation callers run BEFORE
 * `checkStaleAgainstRemote`. Every merged pull request moves the remote
 * default branch, and an Operator (no shell) was then blocked at the next
 * start until a person ran `git pull` by hand — four times on 2026-09-27/28.
 * A checkout that is on the default branch, carries no uncommitted change to a
 * tracked file, and is strictly BEHIND the remote tip can be advanced to it
 * with no loss, so this fast-forwards it (`git merge --ff-only`, after a
 * `git fetch` of the default branch — never a reset, rebase, or checkout) and
 * preparation continues (O1).
 *
 * It moves NOTHING when any of the three unsafe cases holds, naming which one
 * it found and the exact command that clears it (O2): a checkout on ANOTHER
 * branch (or a detached HEAD), one with UNCOMMITTED changes to tracked files
 * (untracked files never block — Traps to avoid), or one carrying LOCAL
 * COMMITS the remote does not have (ahead, or diverged — never discarded).
 * When the remote cannot be reached it refuses exactly as the staleness check
 * does (O3).
 *
 * `cwd`/`resolveRemote` are injected so this is testable against a fixture
 * repo with a local remote and no network — the same discipline
 * `checkStaleAgainstRemote`'s own tests use. The one-line move report (O1) is
 * written to stderr here so a captured brief on stdout is never contaminated,
 * and the `{from,to}` is returned too so a test can assert the move without
 * capturing a stream. A checkout already at the tip is a `noop` (nothing to
 * move; the staleness check that follows confirms it, and the unchanged
 * `checkDirtyPinnedFiles` still guards a dirty pinned file there as before).
 */
export type FastForwardOutcome =
  | { kind: 'noop' }
  | { kind: 'moved'; from: string; to: string }
  | { kind: 'refused'; reason: string }

/**
 * How long a preparation whose own fetch or fast-forward failed waits for the
 * checkout to reach the remote tip, in case another preparation of the same
 * checkout is moving it. No lock file stands between two preparations, so
 * nothing a killed start leaves behind can refuse the next one: after this
 * wait the checkout's own state decides.
 */
export const CONCURRENT_PREPARATION_WAIT_MS = 3000

function pauseMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function fastForwardToRemoteIfSafe(
  cwd?: string,
  resolveRemote: () => { branch: string; sha: string } | null = () => resolveRemoteDefaultBranch(cwd),
  waitMs: number = CONCURRENT_PREPARATION_WAIT_MS
): FastForwardOutcome {
  const run = (args: string[]): { ok: true; out: string } | { ok: false } => {
    try {
      return { ok: true, out: execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
    } catch {
      return { ok: false }
    }
  }

  const remote = resolveRemote()
  if (!remote) return { kind: 'refused', reason: OFFLINE_REFUSAL }

  // Another preparation of this checkout may have moved it: read HEAD again,
  // for up to `waitFor` ms, and report whether it now equals the remote tip.
  const reachedTip = (waitFor: number): boolean => {
    const deadline = Date.now() + waitFor
    for (;;) {
      const now = run(['rev-parse', 'HEAD'])
      if (now.ok && now.out.trim() === remote.sha) return true
      if (Date.now() >= deadline) return false
      pauseMs(100)
    }
  }

  const headRes = run(['rev-parse', 'HEAD'])
  const headSha = headRes.ok ? headRes.out.trim() : ''
  // Already at the remote tip — nothing to fast-forward.
  if (headSha && headSha === remote.sha) return { kind: 'noop' }

  // Unsafe case 1 — on another branch (or a detached HEAD): preparation
  // fast-forwards only a checkout sitting on the default branch.
  const branchRes = run(['symbolic-ref', '--short', '-q', 'HEAD'])
  const currentBranch = branchRes.ok ? branchRes.out.trim() : ''
  if (currentBranch !== remote.branch) {
    const where = currentBranch ? `branch \`${currentBranch}\`` : 'a detached HEAD'
    return {
      kind: 'refused',
      reason:
        `checkout is on ${where}, not the remote default branch \`${remote.branch}\` — ` +
        `preparation fast-forwards only a checkout on the default branch; switch to it first: \`git switch ${remote.branch}\`.`
    }
  }

  // Unsafe case 2 — uncommitted changes to tracked files. `--untracked-files=no`
  // so an operator's scratch file never blocks (Traps to avoid). Never `.trim()`
  // the porcelain blob before slicing: its status codes occupy the first two
  // columns, and trimming would shift every line (the lesson `checkDirtyPinnedFiles`
  // records).
  const statusRes = run(['status', '--porcelain', '--untracked-files=no'])
  if (statusRes.ok && statusRes.out.trim().length > 0) {
    const dirty = statusRes.out
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => l.slice(3).trim())
      .filter(Boolean)
    return {
      kind: 'refused',
      reason:
        `checkout carries uncommitted changes to tracked file(s): ${dirty.join(', ')} — ` +
        'preparation never discards them; commit or stash them first: `git stash`.'
    }
  }

  // Bring the remote default branch's objects local — this updates FETCH_HEAD
  // and the remote-tracking ref only, never HEAD or the working tree, so
  // "move nothing until every unsafe case is cleared" still holds. A fetch that
  // fails after `ls-remote` already succeeded is a transient loss of the
  // remote: refuse as offline (O3).
  // Two preparations fetch the same remote-tracking ref, so one fetch can lose
  // to the other: a failed fetch is retried within the wait, and ends in the
  // offline refusal only when the checkout is still not at the tip.
  const fetchDeadline = Date.now() + waitMs
  let fetchRes = run(['fetch', 'origin', remote.branch])
  while (!fetchRes.ok && Date.now() < fetchDeadline) {
    if (reachedTip(0)) return { kind: 'noop' }
    pauseMs(200)
    fetchRes = run(['fetch', 'origin', remote.branch])
  }
  if (!fetchRes.ok) return reachedTip(0) ? { kind: 'noop' } : { kind: 'refused', reason: OFFLINE_REFUSAL }

  // Unsafe case 3 — HEAD is not an ancestor of the remote tip: the checkout
  // carries local commit(s) the remote does not have (ahead, or diverged), and
  // a fast-forward would either be impossible or silently drop them.
  const isAncestor = run(['merge-base', '--is-ancestor', headSha, remote.sha])
  if (!isAncestor.ok) {
    return {
      kind: 'refused',
      reason:
        `checkout has local commit(s) the remote default branch \`${remote.branch}\` does not have — ` +
        'preparation never discards them; push or integrate them first: `git push`.'
    }
  }

  // Safe: on the default branch, clean, and strictly behind — fast-forward to
  // the remote tip and continue.
  const merge = run(['merge', '--ff-only', remote.sha])
  if (!merge.ok) {
    // A fast-forward that lost to another preparation leaves the checkout at the
    // tip: continue as for a checkout that was there from the start.
    if (reachedTip(waitMs)) return { kind: 'noop' }
    return {
      kind: 'refused',
      reason:
        `fast-forward to the remote default branch \`${remote.branch}\` at \`${remote.sha}\` failed — ` +
        'update the checkout by hand first: `git pull --ff-only`.'
    }
  }
  process.stderr.write(
    `fast-forwarded checkout on \`${remote.branch}\` from \`${headSha}\` to \`${remote.sha}\` before preparing the brief.\n`
  )
  return { kind: 'moved', from: headSha, to: remote.sha }
}

/**
 * The second of the two guarantees: a
 * checkout can equal the remote default branch's tip and still carry
 * uncommitted edits to a file the brief pins — exactly the case that froze a
 * wrong tier and a forbidden file in a prior task (Traps to avoid). Scoped
 * to `pinnedPaths` only — `git status --porcelain -- <pinnedPaths>` — so an
 * operator's unrelated scratch file never blocks preparation.
 */
export function checkDirtyPinnedFiles(pinnedPaths: string[], cwd?: string): string[] {
  if (pinnedPaths.length === 0) return []
  let out: string
  try {
    // Never `.trim()` the raw output: porcelain's status codes occupy the
    // FIRST two columns (e.g. ` M pinned.md`), and trimming the whole blob
    // would eat that leading space, shifting every line's slice and
    // clipping a character off the real filename — found live writing this
    // test.
    out = execFileSync('git', ['status', '--porcelain', '--', ...pinnedPaths], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (err) {
    return [
      `could not check working-tree status for the brief's pinned files: ${err instanceof Error ? err.message : String(err)}`
    ]
  }
  if (!out.trim()) return []
  const dirty = out
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => l.slice(3).trim())
    .filter(Boolean)
  return [
    `checkout carries uncommitted changes to pinned file(s): ${dirty.join(', ')} — commit or discard them before preparing a brief.`
  ]
}

/**
 * Resolves each `boundaryPinnedFiles` token to a real tracked path
 * against `allTrackedFiles` (a `git ls-files` snapshot, injected rather than
 * read here so this stays testable without a real repo) — an exact match, or
 * a UNIQUE suffix match for a path elided from a shared directory prefix in
 * the Boundary prose (e.g. `roles/developer.md` for
 * `harness/processes/vinaya-strict/roles/developer.md`). A token with no
 * directory is a repository-root file named in `Pinned files:` and matches
 * only exactly, never by suffix. A token matching zero or more-than-one
 * tracked file is dropped, never guessed, unless it is an exact new
 * repository path, a root file included, covered by the supplied Surface.
 */
export function resolveBoundaryPaths(tokens: string[], allTrackedFiles: string[], surface?: IssueSurface): string[] {
  const trackedSet = new Set(allTrackedFiles)
  const resolved = new Set<string>()
  for (const token of tokens) {
    if (trackedSet.has(token)) {
      resolved.add(token)
      continue
    }
    // New files need an exact repository path; suffix matching remains tracked-only.
    if (
      surface &&
      !token.split('/').some((part) => part === '.' || part === '..' || part === '') &&
      surface.in.some((glob) => globCoversPath(glob, token)) &&
      !surface.out.some((glob) => globCoversPath(glob, token))
    ) {
      resolved.add(token)
      continue
    }
    // A name with no directory is a repository-root file: it resolves only
    // exactly, above, never to a deeper file that happens to share its name.
    if (!token.includes('/')) continue
    const suffix = `/${token}`
    const suffixMatches = allTrackedFiles.filter((f) => f.endsWith(suffix))
    if (suffixMatches.length === 1) resolved.add(suffixMatches[0] as string)
  }
  return [...resolved]
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch {
    return []
  }
}

function readJson(path: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  } catch {
    return {}
  }
}

function readManifest(dir: string): PackageManifest | null {
  const manifest = readJson(join(dir, 'package.json'))
  return Object.keys(manifest).length === 0 ? null : (manifest as PackageManifest)
}

/** `apps/cli`/`packages/core` → that workspace member's own `package.json` `name` field, or `null` outside any workspace member — never a directory path, per `SurfaceFileFact.packageName`'s own contract. */
export function packageNameForPath(path: string): string | null {
  const m = /^((?:packages|apps)\/[^/]+)\//.exec(path)
  if (!m) return null
  const manifest = readJson(join(m[1] as string, 'package.json'))
  return typeof manifest.name === 'string' ? manifest.name : null
}

function workspaceGlobs(): string[] {
  const root = readJson('package.json')
  return Array.isArray(root.workspaces) ? (root.workspaces as string[]) : []
}

/**
 * `consumersOf(pkg)` built from the live workspace dependency graph — the
 * exact enumeration both `assembleAndRenderBrief*` functions already build
 * inline, exported so `forge-write.ts`'s pre-write
 * `checkBriefSections` call uses the SAME consumer enumeration
 * `checkConsumerTests` grades a rendered brief against, rather than a
 * second, independently-derived one.
 */
export function buildWorkspaceConsumersOf(): (pkg: string) => string[] {
  return buildConsumersOf(workspaceGlobs(), listDirs, readManifest)
}

/**
 * `issue` is the real forge Issue number this brief was rendered from and
 * closes — `task.issue`, resolved below from the tranche's forge-derived
 * task list, never the raw task id a caller passed in as `taskId`. Returned
 * rather than discarded so a caller that only has the task id (`dispatchTask`)
 * can still post to and read from the Issue this brief actually belongs to,
 * instead of reusing the task id as if it were an Issue number — live
 * evidence: dispatching a real task with this field discarded posted its
 * brief on an unrelated, already-merged Issue that happened to share its number.
 *
 * `dispatchBlockerDetails`, on the `ok: false` branch, is the dispatch
 * gate's own classified verdict (`checkDispatchReadiness`'s
 * `blockerDetails`) at the moment `renderBrief` ran — `undefined` when the
 * render never reached that point (an earlier refusal: unresolved repo,
 * stale checkout, task not found, …), `[]` when it ran and found nothing to
 * block on. Dispatch waits only when every classified blocker is an unmerged
 * dependency and no other render gap remains; the Issue write gate uses the
 * same classification to distinguish informational planning findings.
 */
/**
 * One repository-relative path as a given revision holds it — `null` when that
 * revision has no such file. Read with `git show`, never off the working tree:
 * by the time the dispatch premise check runs, `checkStaleAgainstRemote` has
 * already established that `HEAD` IS the remote default branch's tip, so the
 * commit's bytes are the default branch's bytes and an uncommitted local edit
 * can neither satisfy a premise nor break one. `git()` cannot serve here —
 * it trims, and a premise's literal may sit in leading or trailing whitespace.
 */
export function readFileAtRevision(rev: string, path: string, cwd?: string): string | null {
  try {
    return execFileSync('git', ['show', `${rev}:${path}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
  } catch {
    return null
  }
}

/**
 * Which of an Issue's premises a brief preparation asserts.
 *
 * `'all'` — a real dispatch (O3). Every premise is asserted, deferred ones
 * included: an `after #<n>:` premise is unchecked when the Issue is cut
 * precisely because the task that makes it true has not merged yet, so
 * dispatch is the first moment it can be asserted at all. The revision read is
 * the remote default branch's tip, which the freshness gate just established.
 *
 * `'none'` — the pre-write render `task_issue_create`/`task_issue_edit` runs to grade the
 * bytes it is about to send (`forge-write.ts`'s
 * `validateRenderedBriefForIssue`). That render asserts NO premise, for two
 * reasons. A deferred premise is not true yet by construction, so asserting it
 * would refuse the very write the deferral exists to allow (O2) — the exact
 * bypass round 2's review found, where the content gate filtered deferred
 * premises out and this same write re-checked them through the render. And
 * plan time already has its own premise reader, `checkIssuePremises`, which
 * runs on the same write and reads the working tree (O1); a second read here
 * would read the HEAD *commit* instead, and since a plan-time render skips the
 * freshness gate that commit is neither guaranteed to be the default branch
 * nor to match the tree the content gate just graded. One moment, one reader.
 */
export type PremiseScope = 'all' | 'none'

/**
 * **O3 — an Issue's premises, re-checked against the default branch before a
 * brief is rendered.** One refusal line per premise that does not hold,
 * naming it; empty when they all do. `scope` decides whether this render
 * asserts premises at all — see `PremiseScope`; a dispatch passes `'all'`, a
 * plan-time render `'none'`.
 *
 * Under `'none'` the section's own grammar is not graded either: a malformed
 * `## Premises` section is `checkIssuePremises`' finding on that same write,
 * and reporting it twice would double every refusal the Planner reads.
 *
 * The predicate and the refusal wording are the process package's
 * (`checkPremisesHold`), the same ones `task_issue_create`/`task_issue_edit` apply, so
 * the two moments can never disagree about what a premise means.
 *
 * `readAt` is injected for testing against a fixture repository; the default
 * reads the real revision.
 */
export function dispatchPremiseRefusals(
  issueBody: string,
  rev: string,
  scope: PremiseScope = 'all',
  readAt: (rev: string, path: string) => string | null = readFileAtRevision,
  pendingDependencyIssues: readonly number[] = [],
  pendingDependencyTasks: readonly number[] = []
): string[] {
  if (scope === 'none') return []
  const parsed = parseIssuePremises(issueBody)
  if (!parsed.ok) return parsed.errors.map((e) => `Premises: ${e}`)
  const asserted = parsed.value
    .map((premise, index) => ({ premise, index }))
    .filter(({ premise }) => premise.afterIssue === null || !pendingDependencyIssues.includes(premise.afterIssue))
    .filter(({ premise }) => premise.afterTask === null || !pendingDependencyTasks.includes(premise.afterTask))
  return checkPremisesHold(asserted, (path) => readAt(rev, path))
}

/**
 * The tranche task numbers a deferred fact written `after task <n>:` is still
 * waiting on: each dependency written as that bare number which has not merged,
 * whether or not the task has an Issue yet. Empty unless the render holds
 * deferred facts back.
 */
function pendingTasksOf(
  dependsOn: readonly DispatchDependsOnFact[],
  holdBack: boolean,
  ownSlug?: string | null
): number[] {
  if (!holdBack) return []
  return dependsOn.flatMap((d) => {
    const ref = d.merged ? null : classifyEdge(d.id, ownSlug)
    return ref?.kind === 'task' ? [ref.number] : []
  })
}

/**
 * `waiting`, on a preview render only, lists each reason the task cannot start
 * yet — an unmerged dependency or a conflicting task still open — empty when
 * the task can start. A render made to start a task never carries it.
 */
export type AssembleAndRenderBriefResult =
  | { ok: true; brief: string; issue: number; waiting?: string[] }
  | { ok: false; missing: string[]; dispatchBlockerDetails?: DispatchBlocker[] }

/** The only blocker classes that are reasons a planned task waits on another task. */
const WAITING_BLOCKER_CLASSES: ReadonlySet<DispatchBlockerClass> = new Set<DispatchBlockerClass>([
  'depends-on-not-merged',
  'conflicts-with'
])

/**
 * What readiness a render hands `renderBrief`, and whether a deferred premise
 * is held back. A preview whose every blocker is a waiting one reports the
 * task ready to the render and returns those blockers as `waiting`; a preview
 * with any other blocker, and every render that is not a preview, keeps the
 * gate's own verdict. A deferred premise is held back for a preview waiting on
 * an open dependency whichever waiting blocker sits beside it; otherwise only
 * when an open dependency is the only blocker.
 */
export function readinessForRender(
  gate: DispatchResult,
  preview: boolean
): { ready: boolean; blockers: string[]; waiting: string[]; holdBackDeferredPremises: boolean } {
  const details = gate.blockerDetails
  const waitingOnly = details.length > 0 && details.every((b) => WAITING_BLOCKER_CLASSES.has(b.class))
  if (preview && waitingOnly) {
    return { ready: true, blockers: [], waiting: gate.blockers, holdBackDeferredPremises: true }
  }
  const dependencyOnly = details.length > 0 && details.every((b) => b.class === 'depends-on-not-merged')
  return { ready: gate.ready, blockers: gate.blockers, waiting: [], holdBackDeferredPremises: dependencyOnly }
}

/** What reading a published task's review record needs from the forge. */
export type ReviewRecordReaders = {
  /** Reads one Issue's title, body and labels; throws when it cannot be read. */
  readIssue: (issue: number) => IssueText
  /** Reads an Issue's comments, oldest first; throws when they cannot be read. */
  readComments: (issue: number) => RecordComment[]
  /** The trusted principals' logins; throws when the list cannot be read. */
  principals: () => string[]
  /** The review question version now in force. */
  questionVersion: string
}

/**
 * Whether a task's review record holds; `unread` when the forge could not be read, never `missing`.
 * A current record names, in `accepted`, each Surface or edge change it holds despite.
 */
export type ReviewRecordVerdict =
  | { state: 'current'; accepted?: AcceptedChange[] }
  | { state: 'missing' }
  /** `relatedOnly` is present when every change is a related task's text. */
  | { state: 'stale'; changed: string[]; relatedOnly?: true }
  | { state: 'unread'; reason: string }

/** `gh`'s default output buffer for a single Issue's read. */
const ISSUE_READ_MAX_BYTES = 1024 * 1024

/** The review record's readers over `runner`; a read of an Issue or its comments that gets no answer is repeated. */
export function reviewRecordReadersOf(
  runner: ForgeRunner = ghRunner,
  wait: (ms: number) => void = pauseMs
): ReviewRecordReaders {
  return {
    readIssue: (issue) => {
      const out = repeatUnansweredSync(
        () => runner(['issue', 'view', String(issue), '--json', 'title,body,labels'], ISSUE_READ_MAX_BYTES),
        wait
      )
      const parsed = JSON.parse(out) as { title?: string; body?: string; labels?: Array<{ name: string }> }
      return { title: parsed.title ?? '', body: parsed.body ?? '', labels: (parsed.labels ?? []).map((l) => l.name) }
    },
    readComments: (issue) =>
      repeatUnansweredSync(() => readIssueComments(issue, `Issue #${issue}`, runner), wait).map((c) => ({
        body: c.body,
        author: c.author?.login ?? null
      })),
    principals: () => resolveTrustedPrincipals(),
    questionVersion: PLAN_REVIEW_QUESTION_VERSION
  }
}

export const realReviewRecordReaders: ReviewRecordReaders = reviewRecordReadersOf()

/**
 * Whether the review record on a published task's Issue is current, stale or
 * missing. The Issue's comments are read once; its live text and the live text
 * of each related task the record names are read beside them. Nothing is
 * written. A read that fails is `unread` with its reason, never `missing`.
 */
export function readReviewRecord(
  issue: number,
  readers: ReviewRecordReaders = realReviewRecordReaders
): ReviewRecordVerdict {
  try {
    const principals = readers.principals()
    const comments = readers.readComments(issue)
    const live = readers.readIssue(issue)
    const related = new Map<number, IssueText>()
    for (const r of newestPlanReviewRecord(comments, principals)?.related ?? []) {
      try {
        related.set(r.issue, readers.readIssue(r.issue))
      } catch {
        // left out: the judge names it as a related task it could not compare
      }
    }
    const state = judgePlanReviewRecord({
      comments,
      principals,
      live,
      related,
      questionVersion: readers.questionVersion
    })
    if (state.state === 'stale') {
      const relatedOnly = state.changed.every((c) => c.kind === 'related')
      return {
        state: 'stale',
        changed: state.changed.map(describeRecordChange),
        ...(relatedOnly ? { relatedOnly } : {})
      }
    }
    if (state.state === 'current' && state.accepted !== undefined) {
      return { state: 'current', accepted: state.accepted }
    }
    return { state: state.state }
  } catch (err) {
    return { state: 'unread', reason: err instanceof Error ? err.message : String(err) }
  }
}

/** A preview's record reason: only a published Issue read from the forge carries a record. */
function recordWaiting(issue: number, published: boolean, readers: ReviewRecordReaders | undefined): string[] {
  if (!published) return []
  const reason = reviewRecordReason(readReviewRecord(issue, readers))
  return reason === null ? [] : [reason]
}

/** The planner tools that bring a task without a current review record back to one. */
const RECORD_RECOVERY =
  'Bring the task back with the planner tools: `plan_draft_from_issues` to draft the plan from the published Issues, `plan_review_start` to review it, `plan_approve` to approve it, then `plan_publish` to post the record.'

/** The way back when only related tasks changed: a new record without a review, and the review for when that cannot be had. */
const RELATED_RECORD_RECOVERY = `Only related tasks changed: call \`plan_publish\` on the host that stores the plan; while the review and the Principal still approve the plan and the task's own Issue equals the text \`plan_draft_preview\` shows, it posts a new record without a new review. For a plan that is not stored here or is no longer approved, or a task whose own Issue differs from that text, also by an edit that left its record current: ${RECORD_RECOVERY}`

/** One line saying why a task's review record keeps it from starting, or `null` when the record is current. */
export function reviewRecordReason(verdict: ReviewRecordVerdict): string | null {
  switch (verdict.state) {
    case 'current':
      return null
    case 'missing':
      return `the task has no review record: it was never reviewed and approved as part of a published plan. ${RECORD_RECOVERY}`
    case 'stale':
      return `the task's review record is stale — changed since it was posted: ${verdict.changed.join('; ')}. ${verdict.relatedOnly ? RELATED_RECORD_RECOVERY : RECORD_RECOVERY}`
    case 'unread':
      return `the task's review record could not be read, so the task is not known to be reviewed: ${verdict.reason}. Run the command again.`
  }
}

/**
 * Plan-time render options. `skipFreshness` bypasses the fast-forward and
 * staleness checks both callers otherwise run FIRST: checkout freshness is a
 * DISPATCH-time gate (a `task run` renders from the tip), never a plan-time
 * one. A Planner may legitimately cut or edit Issues from a checkout that is
 * behind the remote default branch, and the write gate that renders the brief
 * only to GRADE it (`forge-write.ts`'s `validateRenderedBriefForIssue`) must
 * not refuse them for that. Dispatch omits it (defaults `false`), keeping its
 * own freshness guarantee unchanged.
 */
export type BriefRenderOptions = {
  skipFreshness?: boolean
  /** Dispatch-only write gate/repair, after freshness and Issue resolution, before premises or rendering. */
  beforeIssueRender?: (issue: number, body: string, labels: string[]) => Promise<string>
  /**
   * Which premises this render asserts — see `PremiseScope`. Omitted (a
   * dispatch) is `'all'`; the plan-time write gate passes `'none'`. It rides
   * here rather than as its own positional parameter so one options object
   * carries every "this is a plan-time render, not a dispatch" fact, and a
   * caller cannot set one half of that and forget the other.
   */
  premiseScope?: PremiseScope
  /**
   * A Planner reading the brief before the task starts: a task waiting on an
   * unmerged dependency or an open conflicting task renders in full, and the
   * reasons come back as `waiting`. Omitted (every start), the render refuses
   * such a task exactly as before.
   */
  preview?: boolean
  /**
   * How a preview of a published task reads its review record, which is listed
   * among `waiting` while missing or stale. Omitted, the forge is read. A
   * preview of text the caller supplies (a draft task, a body override) never
   * reads a record: that text is not published.
   */
  reviewRecordReaders?: ReviewRecordReaders
  /** How a tranche task's render reads the forge. Omitted, the forge's own API is read. */
  forgeReads?: TrancheForgeReads
}

/** `assembleAndRenderBriefForIssue`'s render options — plan-time freshness plus the O2 tranche-draft escape hatch. */
export type IssueBriefRenderOptions = BriefRenderOptions & {
  /**
   * O2 — render a tranche-labeled Issue as a DRAFT at create time, before it
   * has an Issue number. `slug` comes from its `vinaya/tranche:*` label,
   * `taskId` from its `[slug] <n> — …` title. Given, the tranche-label refusal
   * below is skipped — a create legitimately cannot go through the tranche
   * path (`assembleAndRenderBrief` reads a forge Issue that does not exist
   * yet) — and the rendered brief carries the tranche identity in its §1
   * header, exactly as dispatch will once the Issue is cut. The brief-schema
   * rules that matter to the write gate (premise pins, Boundary/Surface
   * agreement, section shape) are label-independent, so the draft render
   * refuses precisely what dispatch would.
   */
  trancheDraft?: {
    slug: string
    taskId: string
    /**
     * The tasks of the plan draft this task belongs to. Given, a bare task
     * number in `Depends-on`/`Conflicts-with` resolves to the draft's task of
     * that number (see `resolveDraftEdge`); omitted, the draft has no siblings
     * to resolve against, as for a single Issue being created.
     */
    tasks?: readonly EdgeTaskRef[]
  }
}

/**
 * **O2 — names what dispatch looked for.** A bare "not
 * present in the forge-derived task list" message leaves the operator
 * guessing whether the Issue was never cut, mislabeled, or the title doesn't
 * match — this names the exact title form `vinaya task dispatch` expects,
 * the label it queried, and how many open Issues actually carry that label,
 * so the three causes (no Issue yet, wrong label, wrong title) are
 * distinguishable from the message alone rather than requiring a second
 * `gh issue list` by hand.
 */
export function taskNotFoundMessage(trancheSlug: string, taskId: string, openIssueCount: number): string {
  return (
    `task "${taskId}" is not present in tranche "${trancheSlug}"'s forge-derived task list — ` +
    `looked for an open Issue titled \`[${trancheSlug}] ${taskId} —\` carrying label ` +
    `\`${trancheLabel(trancheSlug)}\`; ${openIssueCount} open Issue(s) carry that label.`
  )
}

/**
 * The refusal for a task Issue that brief assembly cannot render from, decided
 * from the read's outcome alone, or `null` when the read found the Issue among
 * the tranche's open labeled Issues. A failed read says the request to the
 * forge failed, gives the reason when there is one, and says to run the
 * command again; it never says the Issue is closed or unlabeled, because the
 * read learned nothing about the Issue. A read that succeeded without the
 * Issue gives the absence message.
 */
export function taskIssueReadRefusal(
  trancheSlug: string,
  taskId: string,
  issueNumber: number | null,
  read: OpenIssuesRead
): string | null {
  const issueName = issueNumber !== null ? `Issue #${issueNumber}` : 'The Issue'
  if (!read.ok) {
    const reason = read.reason !== null ? `: ${read.reason}` : ''
    return (
      `${issueName} for task "${taskId}" could not be read because the request to the forge failed${reason}. ` +
      'Run the command again.'
    )
  }
  const openIssues = read.issues.get(trancheSlug) ?? []
  if (issueNumber !== null && openIssues.some((i) => i.number === issueNumber)) return null
  return `Issue #${issueNumber ?? 'TBD'} for task "${taskId}" could not be read (closed, or not labeled \`vinaya/tranche:${trancheSlug}\`) — a brief renders only from an open, labeled task Issue.`
}

/**
 * Renders the twelve-section brief for `<tranche> <n>` from the forge and the
 * tree — the exact assembly `brief_render` has always run, callable
 * without an argv/stdout shell around it. `surfaceGlobsOverride`, when given,
 * is the `--surfaces` flag's expanded glob list (brief.ts's own caller);
 * omitted, the Issue's own `## Surface` `in:` list is used instead — the only
 * shape a non-interactive caller like `dispatchTask` can supply, since there
 * is no operator present to type a `--surfaces` flag. An empty `in:` list
 * (no `## Surface` section at all) is not specially handled here: it flows
 * through as zero globs, and `renderBrief`'s own missing-fact check already
 * refuses on `facts.surface.in.length === 0`, naming the Surface section —
 * the same refusal a `--surfaces`-less `brief_render` call would produce.
 *
 * `bodyOverride`, when given, replaces the live forge Issue body used for
 * every section this renders (Objectives/Surface/Parts/Test plan/Stop
 * conditions/rationale) — the pre-write validation path (`forge-write.ts`'s
 * `validateRenderedBriefForIssue`) needs to grade the bytes a tranche-labeled
 * `task_issue_edit`/`task_objectives_edit` is ABOUT to send, not what is on the
 * forge before it lands. `task`/`dependsOn`/`conflictsWith` still come from
 * the tranche's own forge-derived task list, unaffected by a body edit — the
 * same source `assembleAndRenderBrief` always reads those from.
 */
export async function assembleAndRenderBrief(
  trancheSlug: string,
  taskId: string,
  surfaceGlobsOverride?: string[],
  bodyOverride?: string,
  opts?: BriefRenderOptions
): Promise<AssembleAndRenderBriefResult> {
  const repo = resolveRepo()
  if (!repo) {
    return {
      ok: false,
      missing: ['could not resolve owner/repo (set VINAYA_REPO=owner/repo, or confirm `git remote get-url origin`).']
    }
  }

  // O1/O2/O3 — a clean default-branch checkout that is only behind is
  // fast-forwarded to the remote tip first, so a merge moving the remote
  // default branch never blocks the next start; the three unsafe cases and an
  // unreachable remote refuse (`fastForwardToRemoteIfSafe`, the one function
  // both brief-preparation callers run before the staleness check). Done here,
  // before any forge read, so a refused checkout never pays for a Tranche/Issue
  // fetch it is about to refuse anyway. `skipFreshness` bypasses it entirely
  // for the plan-time write gate — freshness is a dispatch-time gate, and a
  // Planner may cut/edit Issues from a checkout that is behind.
  if (!opts?.skipFreshness) {
    const fastForward = fastForwardToRemoteIfSafe()
    if (fastForward.kind === 'refused') return { ok: false, missing: [fastForward.reason] }
  }

  // Read HEAD *after* the fast-forward, so the staleness backstop below and the
  // frozen brief's own `sourceRevision` reflect the tip actually rendered from.
  const headSha = git(['rev-parse', 'HEAD'])
  if (!opts?.skipFreshness) {
    const staleness = checkStaleAgainstRemote(headSha)
    if (staleness.length > 0) return { ok: false, missing: staleness }
  }

  const reads = opts?.forgeReads ?? forgeReadsOf(repo)
  let tranche: { tasks: Task[] }
  try {
    tranche = await reads.tranche(trancheSlug)
  } catch (err) {
    return {
      ok: false,
      missing: [
        `could not derive tranche "${trancheSlug}" from the forge: ${err instanceof Error ? err.message : String(err)}`
      ]
    }
  }
  const task = tranche.tasks.find((t) => t.id === taskId)

  // Fetched here, before the not-found return below, so O2's enriched
  // message can name how many open Issues actually carry the tranche label
  // — the same fetch `openIssueMatch` below needs regardless.
  const openIssuesRead = await reads.openIssues(trancheSlug)
  // A failed read learned nothing about the Issue or the label's count, so it
  // refuses as a failed read before any message that would claim either.
  if (!openIssuesRead.ok) {
    return {
      ok: false,
      missing: [taskIssueReadRefusal(trancheSlug, taskId, task?.issue ?? null, openIssuesRead) ?? '']
    }
  }
  const openIssues = openIssuesRead.issues.get(trancheSlug) ?? []

  if (!task) {
    return {
      ok: false,
      missing: [taskNotFoundMessage(trancheSlug, taskId, openIssues.length)]
    }
  }

  const openIssueMatch = task.issue !== null ? openIssues.find((i) => i.number === task.issue) : undefined

  if (task.issue === null) {
    return { ok: false, missing: [`task "${taskId}" has no Issue (#TBD or blank) — not renderable until one is cut.`] }
  }
  if (!openIssueMatch) {
    const refusal = taskIssueReadRefusal(trancheSlug, taskId, task.issue, openIssuesRead)
    return { ok: false, missing: [refusal ?? ''] }
  }
  const originalBody = bodyOverride ?? openIssueMatch.body
  // The Summary is for the person who approves the task: nothing rendered from here on reads it.
  const issueBody = withoutSummary(
    opts?.beforeIssueRender
      ? await opts.beforeIssueRender(task.issue, originalBody, openIssueMatch.labels)
      : originalBody
  )
  const issueRationalePass = checkIssueRationale(issueBody).status !== 'fail'

  // O3 — the Issue's own premises, re-asserted against the default branch
  // before anything is rendered from them. `opts.premiseScope` is what keeps a
  // plan-time render out of O2's way: omitted (a dispatch) asserts every
  // premise, and the pre-write validation path passes `'none'`.
  const taskRefs = tranche.tasks.map((t) => ({ id: t.id, issue: t.issue }))
  const taskFacts = await reads.taskFacts(trancheSlug, taskRefs)
  const taskById = new Map(tranche.tasks.map((t) => [t.id, t]))

  const dependsOn: DispatchDependsOnFact[] = await Promise.all(
    task.dependsOn.map(async (dep) => {
      const r = await resolveEdge(dep, taskById, taskFacts, repo)
      return dependsOnFactFromEdge(dep, r)
    })
  )
  const conflictsWith: DispatchConflictsWithFact[] = await Promise.all(
    task.conflictsWith.map(async (c) => {
      const r = await resolveEdge(c, taskById, taskFacts, repo, undefined, readOutsideInFlight)
      return { id: c, issue: r.issue, openOrInFlight: r.open }
    })
  )
  const priorTrancheArchival: DispatchPriorTrancheFact[] = []

  const gateInput: DispatchGateInput = {
    trancheSlug,
    task,
    issue: { number: task.issue, state: 'open' },
    issueRationalePass,
    dependsOn,
    conflictsWith,
    priorTask: null,
    priorTrancheArchival,
    principalAllowlist: resolveTrustedPrincipals()
  }
  const gate = checkDispatchReadiness(gateInput)
  const readiness = readinessForRender(gate, opts?.preview === true)

  // A deferred premise is not due while its dependency is the only readiness blocker
  // (a preview: while any dependency is open and only waiting blockers remain).
  // Every other premise still refuses now; once ready, all premises are asserted again.
  const pending = readiness.holdBackDeferredPremises
    ? dependsOn.filter((d) => !d.merged && d.issue !== null).map((d) => d.issue as number)
    : []
  const premiseRefusals = dispatchPremiseRefusals(
    issueBody,
    headSha,
    opts?.premiseScope ?? 'all',
    readFileAtRevision,
    pending,
    pendingTasksOf(dependsOn, readiness.holdBackDeferredPremises, trancheSlug)
  )
  if (premiseRefusals.length > 0) return { ok: false, missing: premiseRefusals }

  const surfaceResult = parseIssueSurface(issueBody)
  const surface: IssueSurface = surfaceResult.ok ? surfaceResult.value : { in: [], out: [] }
  const rationale = parseRationaleFields(issueBody)

  // Every declared Surface glob must resolve through a tracked file or a
  // Boundary-pinned descendant. This catches a typo'd/empty directory while
  // allowing a task to create a pinned new directory. The matches themselves
  // are not what §4's file list is built from (see below): a directory-level
  // glob is never a file-level change set.
  const globs = surfaceGlobsOverride ?? surface.in
  const pinnedFiles = boundaryPinnedFiles(issueBody)
  for (const glob of globs) {
    if (!surfaceEntryResolves(glob, (entry) => expandGlob(entry).length > 0, pinnedFiles)) {
      return { ok: false, missing: [`--surfaces glob "${glob}" matched no tracked file.`] }
    }
  }

  // §4's Create/Modify file list and premise pins are the files the
  // Boundary rationale field actually names — the only per-task source
  // precise enough to produce a brief a developer can act on, since a
  // directory-level Surface glob can only ever name a whole directory.
  const allTrackedFiles = listTrackedFiles()
  const boundaryTokens = boundaryPinnedFiles(issueBody)
  const surfaceFiles: SurfaceFileFact[] = resolveBoundaryPaths(boundaryTokens, allTrackedFiles, surface)
    .sort()
    .map((path) => ({
      path,
      sha256: allTrackedFiles.includes(path) ? sha256OfFile(path) : null,
      packageName: packageNameForPath(path)
    }))

  // O1 — the second of the two guarantees: HEAD can equal the remote
  // default branch's tip and the tree can still be dirty on a file the
  // brief pins. Scoped to `surfaceFiles`' own paths, never the whole tree
  // (Traps to avoid: an unrelated scratch file must never block).
  const dirtiness = checkDirtyPinnedFiles(surfaceFiles.map((f) => f.path))
  if (dirtiness.length > 0) return { ok: false, missing: dirtiness }

  const workspaces = workspaceGlobs()
  const consumersOf = buildConsumersOf(workspaces, listDirs, readManifest)

  const partsResult = parseIssueParts(issueBody)
  const testPlanResult = parseIssueTestPlan(issueBody)
  const stopConditionsResult = parseIssueStopConditions(issueBody)
  const documentationResult = parseIssueDocumentation(issueBody)

  // A whole-suite Test plan line (a bare `bun test`, a
  // directory argument, any `bunx turbo test` form, `vitest run` on a
  // package) must refuse here, naming the offending line, rather than
  // falling through to `renderBrief`'s generic absent-section message: an
  // empty fallback discards `testPlanResult.errors`, which is where the
  // offending line actually lives.
  if (!testPlanResult.ok) return { ok: false, missing: testPlanResult.errors }

  const parts: IssuePart[] = partsResult.ok ? partsResult.value : []
  const testPlan: IssueTestPlan = testPlanResult.value
  const stopConditions: string[] = stopConditionsResult.ok ? stopConditionsResult.value : []
  const documentation: IssueDocumentation = documentationResult.ok
    ? documentationResult.value
    : { kind: 'sources', sources: [] }

  const facts: BriefFacts = {
    trancheSlug,
    taskId,
    title: task.title,
    issue: task.issue,
    projects: task.projects,
    dependsOn: task.dependsOn,
    conflictsWith: task.conflictsWith,
    rationale,
    objectives: (() => {
      const parsed = objectivesOf(issueBody)
      return parsed.ok ? parsed.objectives : []
    })(),
    surface,
    surfaceParseErrors: surfaceResult.ok ? [] : surfaceResult.errors,
    parts,
    testPlan,
    stopConditions,
    documentation,
    checkDecisions: checkDecisionsText(issueBody, registeredCheckNames()),
    premises: (() => {
      const parsed = parseIssuePremises(issueBody)
      return parsed.ok ? parsed.value : []
    })(),
    // An absent `gateCutovers` key resolves to no cutover, so the renderer's
    // missing-`## Objectives`/`## Documentation` refusal grandfathers exactly
    // the class the Issue gate does (O1); this repo restates its own (O2).
    cutovers: resolveGateCutovers(loadConfig()),
    dispatchReady: readiness.ready,
    dispatchBlockers: readiness.blockers,
    surfaceFiles,
    consumersOf,
    docOwnersContent: existsSync(DOC_OWNERS_PATH) ? readFileSync(DOC_OWNERS_PATH, 'utf8') : null,
    sourceRevision: headSha,
    ...repoBriefCommandFacts(repoRootOrCwd())
  }

  const template = readFileSync(TEMPLATE_PATH, 'utf8')
  const result = renderBrief(facts, template)
  return result.ok
    ? {
        ok: true,
        brief: result.brief,
        issue: task.issue,
        ...(opts?.preview === true
          ? {
              waiting: [
                ...readiness.waiting,
                ...recordWaiting(task.issue, bodyOverride === undefined, opts.reviewRecordReaders)
              ]
            }
          : {})
      }
    : { ok: false, missing: result.missing, dispatchBlockerDetails: gate.blockerDetails }
}

/**
 * The tranche task id already carrying `issueNumber`, or `null` when the
 * repository is not known or no task in the tranche's forge-derived list
 * carries this Issue number yet — the pre-write render/validate gate's own way
 * of telling an ordinary edit of an existing tranche-attached task Issue (this
 * lookup succeeds; render it) apart from a brand-new `task_issue_create` still in
 * flight (no real Issue number exists yet to look up — genuinely circular,
 * left dormant the same way it always was). A list that cannot be read throws
 * the read's own error: it says nothing about whether the task is in it.
 */
export async function resolveTrancheTaskId(
  trancheSlug: string,
  issueNumber: number,
  forgeReads?: Pick<TrancheForgeReads, 'tranche'>
): Promise<string | null> {
  const repo = resolveRepo()
  if (!repo) return null
  const tranche = forgeReads
    ? await forgeReads.tranche(trancheSlug)
    : await createForgeSource({ owner: repo.owner, repo: repo.repo }).getTranche(trancheSlug)
  return tranche.tasks.find((t) => t.issue === issueNumber)?.id ?? null
}

/**
 * A not-yet-created (or not-yet-written) Issue has no real number to compare
 * against a cutover-by-Issue-number rule (`checkIssueObjectives`,
 * `checkBlastRadiusScope`'s O4, `checkDocsWithinSurface`,
 * `checkRationaleSurfaceCoverage`) — this sentinel forces every such
 * comparison unambiguously past every cutover, the same fail-closed posture
 * those rules already take for `issueNumber === null`: never a guess that a
 * draft might be old enough to skip a rule. The rendered brief never shows
 * this number: it names such an Issue by the render's own placeholder.
 */
export { DRAFT_ISSUE_SENTINEL } from './brief-render'

/**
 * `assembleAndRenderBriefForIssue`'s pre-write escape hatch — the drafted
 * title/body/labels a forge write is ABOUT to send, so the
 * brief renders from the bytes the write will produce rather than
 * `fetchIssueForBrief`'s live (pre-edit) read of what is on the forge NOW.
 * Given, the function skips the fetch entirely and treats the draft as
 * `OPEN` (a draft has no state yet — nothing to check against `found.state`
 * for a create/edit still in flight).
 */
export type DraftIssueOverride = { title: string; body: string; labels: string[] }

type IssueForBrief = { title: string; body: string; labels: string[]; state: 'OPEN' | 'CLOSED' }

/** A backlog task's Issue, or `null` when it cannot be read; a read that gets no answer is repeated first. */
export function fetchIssueForBrief(
  issueNumber: number,
  runner: ForgeRunner = ghRunner,
  wait: (ms: number) => void = pauseMs
): IssueForBrief | null {
  try {
    const out = repeatUnansweredSync(
      () => runner(['issue', 'view', String(issueNumber), '--json', 'title,body,labels,state'], ISSUE_READ_MAX_BYTES),
      wait
    )
    const parsed = JSON.parse(out) as {
      title: string
      body: string
      labels: { name: string }[]
      state: 'OPEN' | 'CLOSED'
    }
    return {
      title: parsed.title,
      body: parsed.body ?? '',
      labels: parsed.labels.map((l) => l.name),
      state: parsed.state
    }
  } catch {
    return null
  }
}

/**
 * The projects an Issue's `Project:` field names, bold (`**Project:**`,
 * `**Project(s):**`) or plain — read by the one parser the tranche task list
 * reads them with, so every path that renders a brief shows the same Project
 * line for the same body. `[]` when absent.
 */
function extractProjectField(body: string): string[] {
  return projectsFromBody(body)
}

/**
 * A tranche task's own title: its Issue's title without the
 * `[<slug>] <n> — ` prefix, exactly as the tranche task list reads it. The
 * brief's Goal is this title, and its pull request title adds the prefix
 * back once. A title without the prefix is already the task's own.
 */
function trancheTaskTitle(issueTitle: string): string {
  const own = TITLE_PATTERN.exec(issueTitle)?.[3]?.trim()
  return own !== undefined && own !== '' ? own : issueTitle
}

/**
 * Renders the same twelve-section brief as `assembleAndRenderBrief`, but for
 * a backlog Issue with no tranche — `<n>` names
 * the Issue itself, never a tranche+task-id pair. Every section is filled
 * from the Issue's own `## Objectives`/`## Surface`/`## Parts`/
 * `## Test plan`/`## Stop conditions` and its "Dependency rationale" field
 * (`parseRationaleDeps`, edges optional), the same pure parsers
 * `assembleAndRenderBrief` already uses — never a second grammar. Refuses
 * (rather than rendering) when the Issue carries a `vinaya/tranche:*` label:
 * that Issue has a real tranche home and belongs on the tranche path, not
 * this one.
 *
 * `override`, when given, skips `fetchIssueForBrief`
 * entirely and renders from the SUPPLIED title/body/labels instead of a live
 * forge read — the pre-write validation path (`forge-write.ts`'s
 * `validateRenderedBriefForIssue`) needs to grade the bytes a write is about
 * to send, not what is on the forge before it lands. `issueNumber` may be
 * `DRAFT_ISSUE_SENTINEL` for an `task_issue_create` still in flight (no real
 * number exists yet); every other caller passes the real one.
 */
export async function assembleAndRenderBriefForIssue(
  issueNumber: number,
  override?: DraftIssueOverride,
  opts?: IssueBriefRenderOptions
): Promise<AssembleAndRenderBriefResult> {
  const repo = resolveRepo()
  if (!repo) {
    return {
      ok: false,
      missing: ['could not resolve owner/repo (set VINAYA_REPO=owner/repo, or confirm `git remote get-url origin`).']
    }
  }

  // O1/O2/O3 — the same fast-forward-before-staleness step the tranche path
  // runs (see `assembleAndRenderBrief`): both brief-preparation callers of the
  // staleness check share this one function. `skipFreshness` bypasses it for
  // the plan-time write gate, exactly as the tranche path does.
  if (!opts?.skipFreshness) {
    const fastForward = fastForwardToRemoteIfSafe()
    if (fastForward.kind === 'refused') return { ok: false, missing: [fastForward.reason] }
  }

  const headSha = git(['rev-parse', 'HEAD'])
  if (!opts?.skipFreshness) {
    const staleness = checkStaleAgainstRemote(headSha)
    if (staleness.length > 0) return { ok: false, missing: staleness }
  }

  const found: IssueForBrief | null = override
    ? { title: override.title, body: override.body, labels: override.labels, state: 'OPEN' }
    : fetchIssueForBrief(issueNumber)
  if (!found) {
    return { ok: false, missing: [`could not fetch Issue #${issueNumber} (\`gh issue view\`).`] }
  }
  // A tranche-labeled Issue belongs on the tranche path — EXCEPT an O2 draft
  // create (`trancheDraft`), which has no forge Issue for that path to read
  // yet and is rendered here, as a draft, on purpose.
  if (!opts?.trancheDraft && found.labels.some((l) => l.startsWith('vinaya/tranche:'))) {
    return {
      ok: false,
      missing: [
        `Issue #${issueNumber} carries a \`vinaya/tranche:*\` label — it belongs to a tranche and renders via \`vinaya-task-brief <tranche> <n>\`, not the tranche-less backlog path.`
      ]
    }
  }
  if (!override && found.state !== 'OPEN') {
    return { ok: false, missing: [`Issue #${issueNumber} is not open (state: ${found.state}) — not renderable.`] }
  }
  const issueBody = withoutSummary(
    opts?.beforeIssueRender ? await opts.beforeIssueRender(issueNumber, found.body, found.labels) : found.body
  )
  // A tranche-less Issue is a single fix and owes the single-fix rationale; a
  // `trancheDraft` render carries its tranche label and owes all eight fields.
  // A light vibe record (the vibe label, no tranche label) owes only its Boundary.
  const light = isVibeSingleIssue(found.labels)
  const issueRationalePass =
    checkIssueRationale(issueBody, { singleFix: !isTaskIssueLabelSet(found.labels), light }).status !== 'fail'

  // O3 — the same premise re-assertion the tranche path runs, on the one
  // shared function and under the same scope rule; a backlog Issue's premises
  // are premises too, and a backlog Issue's plan-time render is exactly where
  // round 2's review found the deferred-premise double-check.
  // O2 — a tranche draft carries its real tranche identity (slug from the
  // label, id from the title); a backlog Issue's task id is the Issue number
  // itself, as before.
  const effectiveTaskId = opts?.trancheDraft ? opts.trancheDraft.taskId : String(issueNumber)
  // A draft names a task of its own tranche by the bare number or by the
  // tranche's own slug before it; both are read as the bare number, so the
  // render resolves them against the draft's tasks and shows one form.
  const draftSlug = opts?.trancheDraft?.slug
  const ownTaskAsBare = (edge: string): string => {
    if (draftSlug === undefined) return edge
    const ref = classifyEdge(edge, draftSlug)
    return ref?.kind === 'task' ? String(ref.number) : edge
  }
  const parsedDeps = parseRationaleDeps(issueBody)
  const dependsOnIds = parsedDeps.dependsOn.map(ownTaskAsBare)
  const conflictsWithIds = parsedDeps.conflictsWith.map(ownTaskAsBare)
  const task: Task = {
    id: effectiveTaskId,
    title: opts?.trancheDraft ? trancheTaskTitle(found.title) : found.title,
    issue: issueNumber,
    projects: extractProjectField(issueBody),
    dependsOn: dependsOnIds,
    conflictsWith: conflictsWithIds,
    rationaleMarkdown: ''
  }

  // No same-tranche siblings to resolve a bare id against — a backlog Issue's
  // own edges resolve only through `resolveEdge`'s `#NNN`/slug-qualified
  // paths (O2: "optional on such an Issue and enforced when present").
  const taskById = new Map<string, EdgeTaskRef>()
  const factsByTaskId = new Map<string, EdgeFactsSubset>()
  const draftTasks = opts?.trancheDraft?.tasks
  const resolveHere = (edge: string) =>
    draftTasks !== undefined
      ? resolveDraftEdge(edge, draftTasks, repo)
      : resolveEdge(edge, taskById, factsByTaskId, repo)
  const dependsOn: DispatchDependsOnFact[] = await Promise.all(
    task.dependsOn.map(async (dep) => dependsOnFactFromEdge(dep, await resolveHere(dep)))
  )
  const conflictsWith: DispatchConflictsWithFact[] = await Promise.all(
    task.conflictsWith.map(async (c) => {
      const r = await resolveHere(c)
      return { id: c, issue: r.issue, openOrInFlight: r.open }
    })
  )
  const priorTrancheArchival: DispatchPriorTrancheFact[] = []

  const gateInput: DispatchGateInput = {
    trancheSlug: opts?.trancheDraft ? opts.trancheDraft.slug : `issue-${issueNumber}`,
    task,
    issue: { number: issueNumber, state: 'open' },
    issueRationalePass,
    dependsOn,
    conflictsWith,
    priorTask: null,
    priorTrancheArchival,
    principalAllowlist: resolveTrustedPrincipals()
  }
  const gate = checkDispatchReadiness(gateInput)
  const readiness = readinessForRender(gate, opts?.preview === true)

  const pending = readiness.holdBackDeferredPremises
    ? dependsOn.filter((d) => !d.merged && d.issue !== null).map((d) => d.issue as number)
    : []
  const premiseRefusals = dispatchPremiseRefusals(
    issueBody,
    headSha,
    opts?.premiseScope ?? 'all',
    readFileAtRevision,
    pending,
    pendingTasksOf(dependsOn, readiness.holdBackDeferredPremises, opts?.trancheDraft?.slug)
  )
  if (premiseRefusals.length > 0) return { ok: false, missing: premiseRefusals }

  const surfaceResult = parseIssueSurface(issueBody)
  const surface: IssueSurface = surfaceResult.ok ? surfaceResult.value : { in: [], out: [] }
  const rationale = parseRationaleFields(issueBody)

  const globs = surface.in
  const pinnedFiles = boundaryPinnedFiles(issueBody)
  for (const glob of globs) {
    if (!surfaceEntryResolves(glob, (entry) => expandGlob(entry).length > 0, pinnedFiles)) {
      return { ok: false, missing: [`--surfaces glob "${glob}" matched no tracked file.`] }
    }
  }

  const allTrackedFiles = listTrackedFiles()
  const boundaryTokens = boundaryPinnedFiles(issueBody)
  const surfaceFiles: SurfaceFileFact[] = resolveBoundaryPaths(boundaryTokens, allTrackedFiles, surface)
    .sort()
    .map((path) => ({
      path,
      sha256: allTrackedFiles.includes(path) ? sha256OfFile(path) : null,
      packageName: packageNameForPath(path)
    }))

  const dirtiness = checkDirtyPinnedFiles(surfaceFiles.map((f) => f.path))
  if (dirtiness.length > 0) return { ok: false, missing: dirtiness }

  const workspaces = workspaceGlobs()
  const consumersOf = buildConsumersOf(workspaces, listDirs, readManifest)

  const partsResult = parseIssueParts(issueBody)
  const testPlanResult = parseIssueTestPlan(issueBody)
  const stopConditionsResult = parseIssueStopConditions(issueBody)
  const documentationResult = parseIssueDocumentation(issueBody)

  // See the matching comment in `assembleAndRenderBrief`
  // above: a whole-suite refusal must name the offending line, which an
  // empty fallback into `renderBrief`'s generic path would discard.
  if (!testPlanResult.ok && !light) return { ok: false, missing: testPlanResult.errors }

  const parts: IssuePart[] = partsResult.ok ? partsResult.value : []
  const testPlan: IssueTestPlan = testPlanResult.ok
    ? testPlanResult.value
    : { kind: 'commands', lines: [], principal: [], live: [] }
  const stopConditions: string[] = stopConditionsResult.ok ? stopConditionsResult.value : []
  const documentation: IssueDocumentation = documentationResult.ok
    ? documentationResult.value
    : { kind: 'sources', sources: [] }

  const facts: BriefFacts = {
    trancheSlug: opts?.trancheDraft ? opts.trancheDraft.slug : null,
    taskId: effectiveTaskId,
    title: task.title,
    issue: issueNumber,
    projects: task.projects,
    dependsOn: task.dependsOn,
    conflictsWith: task.conflictsWith,
    rationale,
    objectives: (() => {
      const parsed = objectivesOf(issueBody)
      return parsed.ok ? parsed.objectives : []
    })(),
    surface,
    surfaceParseErrors: surfaceResult.ok ? [] : surfaceResult.errors,
    parts,
    testPlan,
    stopConditions,
    documentation,
    checkDecisions: checkDecisionsText(issueBody, registeredCheckNames()),
    premises: (() => {
      const parsed = parseIssuePremises(issueBody)
      return parsed.ok ? parsed.value : []
    })(),
    // See the tranche-task facts above — absent `gateCutovers` → no cutover (O1).
    cutovers: resolveGateCutovers(loadConfig()),
    ...(light ? { light } : {}),
    dispatchReady: readiness.ready,
    dispatchBlockers: readiness.blockers,
    surfaceFiles,
    consumersOf,
    docOwnersContent: existsSync(DOC_OWNERS_PATH) ? readFileSync(DOC_OWNERS_PATH, 'utf8') : null,
    sourceRevision: headSha,
    ...repoBriefCommandFacts(repoRootOrCwd())
  }

  const template = readFileSync(TEMPLATE_PATH, 'utf8')
  const result = renderBrief(facts, template)
  return result.ok
    ? {
        ok: true,
        brief: result.brief,
        issue: issueNumber,
        ...(opts?.preview === true
          ? {
              waiting: [
                ...readiness.waiting,
                ...recordWaiting(issueNumber, !override && !opts.trancheDraft, opts.reviewRecordReaders)
              ]
            }
          : {})
      }
    : { ok: false, missing: result.missing, dispatchBlockerDetails: gate.blockerDetails }
}
