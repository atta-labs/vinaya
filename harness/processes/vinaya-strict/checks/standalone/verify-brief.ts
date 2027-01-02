#!/usr/bin/env bun

/**
 * verify-brief — real, CI-enforced check that a PR-body brief carries every
 * required section. Replaces the
 * `brief-validation` stub in `.github/workflows/archivist.yml`.
 *
 * Thin CLI/Action shim: reads `PR_BODY` from env, derives whether the diff
 * homed in the process's task-contract module. The grammar itself — including exact wording —
 * lives in `src/brief-validation.ts`, not here. Follows `bin/verify-docs.ts`'s
 * exact shape (chdir to repo root; read env; call pure function; print
 * failures; exit).
 *
 * any of them. Chosen over a manual `TOUCHES_LOCK` env var because it can't be
 * forgotten by whoever wires the CI step — the signal is derived from the diff
 * itself, the same way `verify-docs.ts` derives tier from the diff when no
 * `Tier:` field is present.
 *
 * Bypass rule: the exemption is for bodies that are **not briefs**, not for
 * branches that are not tasks. An ordinary non-task PR (a one-line dependency
 * bump) carries no brief and must not be forced to grow one — that is what the
 * bypass protects. But the branch name was the wrong proxy for it: a standalone
 * `fix/*` brief is a brief, and under the old branch-only rule it bypassed every
 * section check (a fix brief shipped with no §7 doc-update list and nothing
 * caught it). So `verify-brief` validates when the branch is `task/<tranche>/<n>`
 * **or** the body is brief-shaped (`isBriefShaped`), and bypasses only when
 * neither holds. `Closes #N` stays a task-branch-only requirement — see
 * `BriefSectionsOptions.requireClosesN`. Reads `BRANCH` the same way
 * `verify-coherence.ts --closes-n` does.
 *
 * Authoring-time entry (`--body-file <path>`): the same validator, run against a
 * brief file before a PR (or even a branch) exists, so the Planner can gate a
 * brief at authoring time instead of discovering the gap in CI after dispatch.
 * With no `BRANCH`/`--branch`, the branch is inferred from the brief's own Step 0
 * `git worktree add … -b <branch>` line, which is where a brief declares what it
 * is going to be.
 *
 * Plan-PR Closes guard: runs BEFORE the non-task-branch bypass above,
 * since a `plan/*` branch is itself non-task and would otherwise never reach
 * a brief-shape check at all. See `checkPlanPrNoCloses` in `src/brief-validation.ts`.
 */

import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { buildConsumersOf, type PackageManifest } from '../../tools/task-contract/consumer-enumeration'
import {
  checkBriefSections,
  checkForgeTitle,
  checkPlanPrNoCloses,
  inferBranchFromBody,
  isBriefShaped,
  resolveNewestFrozenBrief
} from '../../tools/task-contract/brief-validation'
import {
  hasObjectivesHeading,
  isIssueNotFoundError,
  type Objective,
  objectivesOf
} from '../../tools/task-contract/objectives'
import { readTierFromPrBody } from '../../tools/task-contract/pr-tier'
import { extractIssue } from '@harness/kernel/adapters/code-host/github/extract-issue'
import { REGION_PREFIXES } from '../../tools/legacy-markers'
import { readConfigObjectivesSinceIssue } from '../../tools/task-contract/objectives-cutover-config'
import { readConfigPrincipals } from '../../tools/task-contract/principals-config'
import { quietRepositoryTracker, rootCause } from '../../tools/task-contract/forge/task-tracker'

/** Immediate child directory names of `dir` — `deriveWorkspaceMemberDirs`'s injected filesystem access. Missing/unreadable `dir` degrades to `[]`, never throws. */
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
  const manifest = readJson(`${dir}/package.json`)
  return Object.keys(manifest).length === 0 ? null : (manifest as PackageManifest)
}

/**
 * `checkConsumerTests`'s consumer enumeration (task 10 round-2 ruling item 4)
 * — the SAME `buildConsumersOf` `apps/cli`'s `check-brief-shape.ts` wires for
 * the CI entry point, so a brief that passes here at authoring time cannot
 * be refused for a different reason once dispatched. Reads relative to
 * `REPO_ROOT` (this script has already `chdir`'d to the caller's Git root when this
 * runs).
 */
function buildConsumersOfLocal(): (pkg: string) => string[] {
  const root = readJson('package.json')
  const workspaces = Array.isArray(root.workspaces) ? (root.workspaces as string[]) : []
  return buildConsumersOf(workspaces, listDirs, readManifest)
}

// Captured BEFORE the chdir below: a relative `--body-file` path is relative to
// where the author ran the command, not to the repo root this script moves to.
const BRIEF_INVOCATION_CWD = process.cwd()
const REPO_ROOT = (() => {
  for (const candidate of [BRIEF_INVOCATION_CWD, import.meta.dirname]) {
    try {
      const root = execFileSync('git', ['-C', candidate, 'rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      if (root !== '') return root
    } catch {
      // Try the script location when the caller is not inside a Git checkout.
    }
  }
  return join(import.meta.dirname, '../../../../..')
})()
process.chdir(REPO_ROOT)

const TASK_BRANCH_PATTERN = /^task\/[^/]+\/[^/]+$/

/**
 * A flag's parse outcome. The three cases are kept distinct because collapsing
 * "absent" and "present but unparseable" into one `null` is a silent-green path:
 * `--body-file` with a fumbled path (shell glob, tab-completion miss, wrong arg
 * order) would fall through to the empty-`PR_BODY` branch and exit 0, handing the
 * Planner a green on a brief nobody graded — the exact failure class this
 * gate exists to eliminate, reintroduced through its own new entry point.
 */
type FlagRead = { state: 'absent' } | { state: 'value'; value: string } | { state: 'missing-value' }

/** Reads `--flag value` or `--flag=value` from argv. See `FlagRead` for why the empty case is not `null`. */
function readFlag(argv: string[], name: string): FlagRead {
  const idx = argv.indexOf(`--${name}`)
  if (idx !== -1) {
    const next = argv[idx + 1]
    if (next !== undefined && !next.startsWith('--')) return { state: 'value', value: next }
    return { state: 'missing-value' }
  }
  const inline = argv.find((a) => a.startsWith(`--${name}=`))
  if (inline !== undefined) {
    const value = inline.slice(name.length + 3)
    return value.length > 0 ? { state: 'value', value } : { state: 'missing-value' }
  }
  return { state: 'absent' }
}

/** Whether a tracker read failed because there is no such Issue. */
function isMissingIssue(err: unknown): boolean {
  return isIssueNotFoundError(err) || isIssueNotFoundError(rootCause(err))
}

/** The Issue's body — the one live read `resolveIssueObjectives` needs; `null` when there is no such Issue. */
async function fetchIssueBodyForObjectives(issueNumber: number): Promise<string | null> {
  const task = await (await quietRepositoryTracker()).getTask(String(issueNumber))
  return task === null ? null : (task.body ?? '')
}

type IssueComment = { body: string; author: string | null }

/** The Issue's comments — the one live read `resolveGradedBody` needs; `null` when there is no such Issue. */
async function fetchIssueCommentsForGrading(issueNumber: number): Promise<IssueComment[] | null> {
  const tracker = await quietRepositoryTracker()
  try {
    const comments = await tracker.listComments(String(issueNumber))
    return comments.map((c) => ({ body: c.body, author: c.author ?? null }))
  } catch (err) {
    // The refusal of a comment list does not say whether the Issue exists; the Issue's own read does.
    if ((await tracker.getTask(String(issueNumber))) === null) return null
    throw err
  }
}

type GradedBodyResolution = { ok: true; body: string } | { ok: false; message: string }

/**
 * The body `checkBriefSections` actually grades (plan-brief-v1 task 3,
 * #428 — folded in from #422). On a task branch, the brief lives on the
 * task Issue's frozen `vinaya:brief:v1` comment posted by `dispatchTask`
 * (`vinaya task dispatch`), never in the PR body — so that comment, not
 * `PR_BODY`, is what gets graded. This is the SAME resolution
 * `harness/processes/vinaya-strict/checks/bin/check-brief-shape.ts` runs in CI (`resolveGradedBody`
 * there), so the authoring-time entry point here and the CI gate cannot
 * disagree about a post-split brief. A non-task branch is unchanged: its
 * brief, if any, is still authored directly into the body being graded.
 */
async function resolveGradedBody(prBody: string, taskBranch: boolean): Promise<GradedBodyResolution> {
  if (!taskBranch) return { ok: true, body: prBody }

  const principals = readConfigPrincipals()
  if (!principals.ok) return { ok: false, message: principals.reason }

  const { issue } = extractIssue(prBody, REGION_PREFIXES)
  if (issue === null) {
    return { ok: false, message: 'not dispatched — no `Closes #N` in the PR body to resolve the task Issue.' }
  }

  let comments: IssueComment[] | null
  try {
    comments = await fetchIssueCommentsForGrading(issue)
  } catch (err) {
    // Same treatment `resolveIssueObjectives` already gives an unresolvable
    // Issue number just below (a fixture's placeholder `Closes #999`, a
    // deleted Issue): additive exemption, never a new hard-failure mode for
    // a resource nothing required before this task. A DIFFERENT fetch
    // failure (network, auth, rate-limit) still hard-fails.
    if (isMissingIssue(err)) return { ok: true, body: prBody }
    return {
      ok: false,
      message: `could not fetch Issue #${issue}'s comments from the tracker to grade the dispatched brief: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  if (comments === null) return { ok: true, body: prBody }
  const comment = resolveNewestFrozenBrief(comments, principals.principals)
  if (!comment) {
    return { ok: false, message: `not dispatched — no \`vinaya:brief:v<k>\` comment on Issue #${issue}.` }
  }
  return { ok: true, body: comment.content }
}

/**
 * The Issue's `## Objectives` list `checkObjectivesCopy`/`checkObjectivesCoverage`
 * compare the brief's own section against — read live from the forge on a
 * task branch (`Closes #N`'s Issue), or the body's own section on a
 * standalone brief with no Issue to compare against (Traps: "the body's own
 * section when there is no Closes" is the one branch-dependent rule in this
 * task).
 *
 * `null` means the objectives checks do not apply at all, and `main()`
 * skips wiring `issueObjectives` in that case — never forced onto a body
 * with nothing to compare:
 *   - a task branch whose `Closes #N` is missing/malformed (`checkClosesN`,
 *     wired separately in `checkBriefSections`, already refuses that);
 *   - a task branch whose linked Issue is below the resolved Objectives
 *     cutover (`gateCutovers.objectivesSinceIssue`, read from `vinaya.config.json`;
 *     `null` = no cutover, every Issue graded, O1) — the cutover that keeps the
 *     pre-gate stock green flows down to the brief that closes it, the same as
 *     it does to the Issue itself;
 *   - a standalone (non-task) brief carrying no `## Objectives` section at
 *     all — the quick lane never had this obligation before this task, and
 *     nothing forces it to grow one now.
 * A body that DOES carry a section (a task branch's linked Issue at/above
 * the cutover, or a standalone brief that opted in) is held to it: a
 * malformed section returns `[]`, so `checkObjectivesCopy` re-parses the
 * brief itself and surfaces the real parse error rather than passing
 * silently.
 *
 * An Issue number that does not resolve (a fixture's placeholder
 * `Closes #999`, a deleted Issue) returns `null`, logged but non-fatal —
 * the checks this task's cutover already exempts (an Issue below
 * `OBJECTIVES_SINCE_ISSUE`, a missing `Closes #N`) are proof the objectives
 * checks are additive, never a new hard-failure mode for a resource that
 * was never required before. A DIFFERENT fetch failure — network, `gh`
 * auth, rate-limit — is not that case: it means the comparison could not
 * be run, not that it passed, so it exits non-zero rather than silently
 * skipping (`isIssueNotFoundError`).
 */
async function resolveIssueObjectives(prBody: string, isTaskBranch: boolean): Promise<Objective[] | null> {
  if (!isTaskBranch) {
    if (!hasObjectivesHeading(prBody)) return null
    const own = objectivesOf(prBody)
    return own.ok ? own.objectives : []
  }
  const { issue } = extractIssue(prBody, REGION_PREFIXES)
  let cutover: number | null
  try {
    cutover = readConfigObjectivesSinceIssue()
  } catch (error) {
    console.error(`\n[verify-brief] FAILED — ${(error as Error).message}`)
    process.exit(1)
  }
  if (issue === null || (cutover !== null && issue < cutover)) return null
  const skip = (): null => {
    console.log(`[verify-brief] Issue #${issue} does not resolve — skipping the objectives checks for this run.`)
    return null
  }
  try {
    const body = await fetchIssueBodyForObjectives(issue)
    if (body === null) return skip()
    const parsed = objectivesOf(body)
    return parsed.ok ? parsed.objectives : null
  } catch (err) {
    if (isMissingIssue(err)) return skip()
    console.error(
      `\n[verify-brief] FAILED — could not fetch Issue #${issue}'s body from the tracker to compare Objectives: ${(err as Error).message}`
    )
    process.exit(1)
  }
}

/** Exits non-zero on a flag that was passed with no usable value; returns `null` only when truly absent. */
function requireFlagValue(argv: string[], name: string): string | null {
  const read = readFlag(argv, name)
  if (read.state === 'missing-value') {
    console.error(`\n[verify-brief] FAILED — \`--${name}\` was passed with no value.`)
    console.error(`[verify-brief] Usage: --${name} <value> (or --${name}=<value>).`)
    process.exit(1)
  }
  return read.state === 'value' ? read.value : null
}

export async function main(): Promise<void> {
  // Title grammar is universal (every PR title rides into merge commits and
  // derived views), so it runs BEFORE the non-task-branch bypass — the ring-1
  // backstop for checkForgeTitle, which otherwise lives only in the wrappers.
  const prTitle = process.env.PR_TITLE ?? ''
  if (prTitle) {
    const t = checkForgeTitle(prTitle)
    if (t.status === 'fail') {
      console.error('\n[verify-brief] FAILED — title grammar:\n')
      for (const e of t.errors) console.error(`  ✗ ${e}`)
      process.exit(1)
    }
  }

  const bodyFile = requireFlagValue(process.argv, 'body-file')
  let prBody = process.env.PR_BODY ?? ''
  if (bodyFile !== null) {
    const path = resolve(BRIEF_INVOCATION_CWD, bodyFile)
    try {
      prBody = readFileSync(path, 'utf8')
    } catch {
      console.error(`\n[verify-brief] FAILED — could not read --body-file: ${path}`)
      process.exit(1)
    }
    console.log(`[verify-brief] reading brief from ${path}`)
  }

  // `||`, not `??`: an env var set to the empty string is *unset* for this
  // purpose, and `??` treats `''` as a real value — so `BRANCH=""` (how a shell
  // exports a var it has no value for, and how the test harness normalises the
  // environment) silently won over Step 0 inference and left the branch empty.
  const branch = requireFlagValue(process.argv, 'branch') || process.env.BRANCH || inferBranchFromBody(prBody)

  const planGuard = checkPlanPrNoCloses(branch, prBody)
  if (planGuard.status === 'fail') {
    console.error('\n[verify-brief] FAILED — plan-PR Closes guard violated:\n')
    for (const e of planGuard.errors) console.error(`  ✗ ${e}`)
    console.error('\n[verify-brief] Fix the PR body and push again.')
    process.exit(1)
  }

  const isTaskBranch = TASK_BRANCH_PATTERN.test(branch)

  if (branch && !isTaskBranch && !isBriefShaped(prBody)) {
    console.log(`[verify-brief] non-task branch (${branch}) and PR body is not brief-shaped — bypass.`)
    process.exit(0)
  }

  if (!prBody) {
    console.log('[verify-brief] PR_BODY env var is empty; nothing to check.')
    console.log('[verify-brief] PASS (no body — likely a local invocation; CI sets PR_BODY automatically).')
    process.exit(0)
  }

  // `--body-file` is the authoring-time entry, run before a branch (let
  // alone a dispatched task Issue) necessarily exists — grade the file's
  // own content directly, never fetch an Issue comment that cannot exist
  // yet. Only the real `PR_BODY` path substitutes the frozen Issue comment.
  const gradedBodyResolution: GradedBodyResolution =
    bodyFile === null ? await resolveGradedBody(prBody, isTaskBranch) : { ok: true, body: prBody }
  if (!gradedBodyResolution.ok) {
    console.error(`\n[verify-brief] FAILED — ${gradedBodyResolution.message}`)
    process.exit(1)
  }
  const gradedBody = gradedBodyResolution.body

  const issueObjectives = await resolveIssueObjectives(prBody, isTaskBranch)

  const { errors } = checkBriefSections(gradedBody, readTierFromPrBody, {
    requireClosesN: isTaskBranch,
    consumersOf: buildConsumersOfLocal(),
    issueObjectives: issueObjectives ?? undefined
  })

  if (!isTaskBranch) {
    console.log(
      `[verify-brief] brief-shaped body on a non-task branch (${branch || 'none'}) — validating sections; \`Closes #N\` not required.`
    )
  }

  if (errors.length > 0) {
    console.error(`\n[verify-brief] FAILED — ${errors.length} section(s) malformed or missing:\n`)
    for (const e of errors) console.error(`  ✗ ${e}`)
    console.error('\n[verify-brief] Fix the PR body brief and push again.')
    process.exit(1)
  }

  console.log('[verify-brief] All required brief sections present.')
  console.log('[verify-brief] PASS.')
  process.exit(0)
}

if (import.meta.main) {
  await main()
}
