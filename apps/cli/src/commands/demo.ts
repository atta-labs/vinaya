// `vinaya demo break` — the productized belief moment.
//
// On an ISOLATED, DISCARDABLE branch of the CURRENT repo (never a separate
// temp-dir sandbox): stage a small file, attempt a real `git commit` whose
// message breaks the repository's commit convention, let the REAL installed
// `commit-msg` hook refuse it with its real output, commit again with a
// message in the right form, then clean up.
//
// Why the commit message: the `commit-msg` hook runs on every branch of every
// installed repository and needs no pull request, Issue or bound document, so
// its refusal is deterministic. A check that judges a pull request is skipped
// at commit time and cannot show a refusal here.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { TRACKED_HOOK_DIR } from '@harness/workflow/integration/artifacts.js'
import { resolveHookDir } from '@harness/kernel/connectors/git/detect.js'
import { resolveManagedBlockPath } from '@harness/kernel/gates/ops.js'

const DEMO_BRANCH_PREFIX = 'vinaya/demo-break-'
const FIXTURE_PATH = '.vinaya-demo.txt'
const BAD_MESSAGE = 'try the hooks'
const GOOD_MESSAGE = 'Chore(demo): try the hooks'
const STATE_FILENAME = 'vinaya-demo-state.json'

type DemoState = { originalBranch: string; demoBranch: string }

type CommitResult = { status: number; stdout: string; stderr: string }

function gitCapture(repoRoot: string, args: string[]): string {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/**
 * The current branch name — never `git rev-parse --abbrev-ref HEAD`, which
 * throws `fatal: ambiguous argument 'HEAD'` on an UNBORN branch (a fresh
 * repo with zero commits: HEAD is a valid symbolic ref, it just doesn't
 * resolve to a commit yet). `symbolic-ref` answers the question this
 * command actually needs — "what branch am I on" — without requiring a
 * commit to exist, and only fails when HEAD is genuinely detached (a raw
 * SHA, no symbolic ref at all), which is exactly the case callers already
 * handle via the `'HEAD'` sentinel below.
 */
function currentBranchName(repoRoot: string): string {
  try {
    return gitCapture(repoRoot, ['symbolic-ref', '--short', 'HEAD'])
  } catch {
    return 'HEAD'
  }
}

function branchExists(repoRoot: string, name: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return true
  } catch {
    return false
  }
}

/** Collision-safe: retries with a fresh timestamp+random suffix if a name is somehow already taken. */
function createDemoBranch(repoRoot: string): string {
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = `${DEMO_BRANCH_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    if (!branchExists(repoRoot, candidate)) {
      gitCapture(repoRoot, ['checkout', '-b', candidate])
      return candidate
    }
  }
  throw new Error('Could not generate a collision-free demo branch name after 5 attempts.')
}

/** The real gitdir for this checkout — a worktree's is private (`.git/worktrees/<name>`), never the shared `.git` of the main checkout, so state from concurrent worktrees never collides. */
function gitDirAbs(repoRoot: string): string {
  const raw = gitCapture(repoRoot, ['rev-parse', '--git-dir'])
  return isAbsolute(raw) ? raw : join(repoRoot, raw)
}

/**
 * Crash recovery: a state file left on disk means a prior run never reached
 * its own cleanup (a crash mid-demo). Never a prefix-glob sweep — only the
 * ONE demo branch this run's own state file names is ever touched (a real
 * branch a user happened to name with the reserved prefix must never be
 * force-deleted as collateral).
 *
 * If the process is currently sitting on that stray demo branch, its staged
 * fixture (the exact "commit refused, guided fix pending" window this
 * command's own demo lives in) is discarded with `reset --hard` + `clean -fd`
 * BEFORE switching away — `git checkout` alone carries a staged-but-uncommitted
 * change across branches, which would otherwise land the fixture on the
 * user's real original branch (the exact defect this fixes).
 */
function recoverFromCrash(repoRoot: string, statePath: string): void {
  const currentBranch = currentBranchName(repoRoot)
  let state: DemoState | null = null
  if (existsSync(statePath)) {
    try {
      state = JSON.parse(readFileSync(statePath, 'utf-8')) as DemoState
    } catch {
      state = null
    }
  }

  const onStrayBranch = currentBranch.startsWith(DEMO_BRANCH_PREFIX)
  if (!state) {
    if (onStrayBranch) {
      throw new Error(
        `On a leftover demo branch \`${currentBranch}\` with no recoverable state file. ` +
          'Checkout the branch you want manually, then re-run `vinaya quickstart`.'
      )
    }
    return
  }

  process.stdout.write('→ Found a leftover demo branch from a previous run — cleaning it up first.\n')

  if (onStrayBranch) {
    gitCapture(repoRoot, ['reset', '--hard'])
    gitCapture(repoRoot, ['clean', '-fd'])
    if (!branchExists(repoRoot, state.originalBranch)) {
      throw new Error(
        `Recorded original branch \`${state.originalBranch}\` no longer exists. ` +
          'Checkout the branch you want manually, then re-run `vinaya quickstart`.'
      )
    }
    gitCapture(repoRoot, ['checkout', state.originalBranch])
  }

  if (branchExists(repoRoot, state.demoBranch)) {
    gitCapture(repoRoot, ['branch', '-D', state.demoBranch])
  }
  rmSync(statePath, { force: true })
}

function attemptCommit(repoRoot: string, message: string): CommitResult {
  const result = spawnSync('git', ['commit', '-m', message], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/**
 * `reset --hard` + `clean -fd` run BEFORE `checkout`, on the demo branch,
 * every time — even on the plain success path, where they are a no-op
 * (nothing to discard once the fix commit lands) — for symmetry with the
 * failure paths that call this same function while the fixture is still
 * staged, uncommitted, on the demo branch. `git checkout` alone carries a
 * staged-but-uncommitted file across branches; skipping this step here is
 * exactly how the fixture would land on the user's real original branch.
 */
function cleanup(repoRoot: string, originalBranch: string, demoBranch: string, statePath: string): void {
  gitCapture(repoRoot, ['reset', '--hard'])
  gitCapture(repoRoot, ['clean', '-fd'])
  gitCapture(repoRoot, ['checkout', originalBranch])
  gitCapture(repoRoot, ['branch', '-D', demoBranch])
  if (existsSync(statePath)) rmSync(statePath, { force: true })
}

/**
 * The testable core — takes an explicit `repoRoot` rather than reading
 * `process.cwd()` internally (that indirection lives in `demoBreakCommand`),
 * so tests drive it against a disposable fixture repo directly.
 */
export async function runDemoBreak(repoRoot: string, args: string[]): Promise<number> {
  const keep = args.includes('--keep')

  const hookDir = resolveHookDir(repoRoot)
  const hookPath = resolveManagedBlockPath(repoRoot, `${hookDir}/commit-msg`)
  if (!existsSync(hookPath)) {
    console.error('Vinaya hooks are not installed in this repo. Run `vinaya init` first.')
    return 1
  }
  // Tracked hooks are only real once `core.hooksPath` routes git at them —
  // in an unarmed working copy (a fresh clone) the demo's commit would sail
  // through and "demonstrate" a gate that never fired.
  if (hookDir === TRACKED_HOOK_DIR) {
    let armed = false
    try {
      armed = gitCapture(repoRoot, ['config', '--get', 'core.hooksPath']) === TRACKED_HOOK_DIR
    } catch {
      armed = false
    }
    if (!armed) {
      console.error(
        `Vinaya hooks are tracked at ${TRACKED_HOOK_DIR} but core.hooksPath is not set in this working copy — ` +
          `ring 0 is inert. Run \`git config core.hooksPath ${TRACKED_HOOK_DIR}\` first.`
      )
      return 1
    }
  }

  const statePath = join(gitDirAbs(repoRoot), STATE_FILENAME)
  recoverFromCrash(repoRoot, statePath)

  const dirty = gitCapture(repoRoot, ['status', '--porcelain'])
  if (dirty.length > 0) {
    console.error(
      'Working tree has uncommitted changes. Commit or stash them before running `vinaya quickstart` — ' +
        'the demo never touches a dirty tree.'
    )
    return 1
  }

  const originalBranch = currentBranchName(repoRoot)
  if (originalBranch === 'HEAD') {
    console.error('Cannot run `vinaya quickstart` from a detached HEAD — checkout a branch first.')
    return 1
  }

  const demoBranch = createDemoBranch(repoRoot)
  writeFileSync(statePath, JSON.stringify({ originalBranch, demoBranch } satisfies DemoState), 'utf-8')
  process.stdout.write(`\n→ Created isolated branch \`${demoBranch}\` off \`${originalBranch}\`.\n\n`)

  writeFileSync(
    join(repoRoot, FIXTURE_PATH),
    'Staged by the refusal-then-fix proof; deleted with its branch.\n',
    'utf-8'
  )
  gitCapture(repoRoot, ['add', FIXTURE_PATH])

  process.stdout.write(
    `Staged \`${FIXTURE_PATH}\`.\nAttempting to commit with the message "${BAD_MESSAGE}", which has no type…\n\n`
  )

  const badResult = attemptCommit(repoRoot, BAD_MESSAGE)
  if (badResult.status === 0) {
    console.error(
      'Expected the installed hook to refuse this commit, but it passed — the demo cannot show a real refusal here.'
    )
    cleanup(repoRoot, originalBranch, demoBranch, statePath)
    return 1
  }
  process.stdout.write('✗ Commit refused — the real installed hook output:\n\n')
  process.stdout.write(badResult.stdout)
  process.stdout.write(badResult.stderr)

  process.stdout.write(`\n→ Fixing the message: "${GOOD_MESSAGE}"…\n\n`)
  const goodResult = attemptCommit(repoRoot, GOOD_MESSAGE)
  if (goodResult.status !== 0) {
    console.error('The commit still failed with a valid message — this demo cannot proceed:\n')
    console.error(goodResult.stdout)
    console.error(goodResult.stderr)
    cleanup(repoRoot, originalBranch, demoBranch, statePath)
    return 1
  }
  process.stdout.write('✓ Commit passed — the fix worked.\n')

  if (keep) {
    if (existsSync(statePath)) unlinkSync(statePath)
    process.stdout.write(`\n--keep: leaving \`${demoBranch}\` checked out for you to inspect. Clean up with:\n\n`)
    process.stdout.write(`  git checkout ${originalBranch} && git branch -D ${demoBranch}\n`)
    return 0
  }

  cleanup(repoRoot, originalBranch, demoBranch, statePath)
  process.stdout.write(`\n✓ Cleaned up — back on \`${originalBranch}\`, \`${demoBranch}\` deleted.\n`)
  return 0
}

import type { SurfaceExemption } from '@harness/workflow/tools/pr-report/surface-exemption'

/**
 * Not a routed command: `quickstart` runs this refusal-then-fix proof as its step 5 (the
 * `demo break` route it once had is removed). It is a step of that command, not a command.
 */
export const SURFACE_EXEMPTIONS: Record<string, SurfaceExemption> = {
  'demo.ts': { date: '2026-11-08', callsToday: 0, retiresVia: 'quickstart' }
}
