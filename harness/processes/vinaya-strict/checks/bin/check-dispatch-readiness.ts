#!/usr/bin/env bun

/**
 * Core check: dispatch-readiness. Thin adapter over `@attalabs/process-vinaya`'s
 * `checkDispatchReadiness` — mirrors `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts`'s
 * gate-mode input assembly, scoped to ONE task rather than every task in the
 * repo — the same narrowing `harness/processes/vinaya-strict/checks/standalone/verify-brief.ts`/
 * `verify-coherence.ts` already use. That one task is either the CURRENT
 * task branch (derived from `BRANCH`/the current git branch,
 * `task/<tranche>/<n>`) or, given directly as `<tranche> <n>` positional
 * args (issue-661, O2), a task named explicitly — evaluated through the
 * exact same `runTrancheMode` assembly either way, reachable from any
 * branch, not only that task's own.
 *

 * Tranche state is read ONLY through a `StateSource`
 * (`createForgeSource` from `@attalabs/vinaya-sources`) — no hardcoded state
 * path (task 2's ratified corollary). Forge facts come only from the two
 * primitives `@attalabs/process-vinaya` re-exports for this purpose: `fetchForgeFacts`
 * and `fetchOpenIssuesByLabel`.
 *
 * `resolveRepo`/token discovery below are NOT re-derivations of a governance
 * fact — they're the same small env-or-git-remote / env-or-`gh` recipe
 * the forge-state modules's `resolveRepo`/`resolveGithubToken` use, kept
 * local because those two functions are not re-exported from `@attalabs/process-vinaya`
 * (a purity fix) and this module's dependency boundary is
 * `@attalabs/process-vinaya` + `@attalabs/vinaya-sources` only.
 *
 * The prior-tranche-archival predicate is resolved in tranche mode by
 * `resolvePriorTrancheArchival` (the forge-state modules), the same
 * resolution `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts` calls. A read it could
 * not complete is a `severity:infra` error with exit `1`, never a pass by
 * default. Backlog-Issue mode names no project, so it passes an empty list.
 *
 * Second known gap (issue-661, O2; escalated severity:strategy — see the PR
 * body's Decisions section): off a task branch with no `<tranche> <n>`
 * argument either, this still exits `0` rather than the runner's own
 * `status: 'skipped'`. That status exists only as `checks/runner.ts`'s
 * pre-spawn `shouldSkip` outcome, decided from static `CheckSpec` fields
 * before a check process is ever spawned — nothing lets a running check ask
 * for it from inside itself, and `contract.ts`'s own documented exit-code
 * contract (0 = pass, 1 = findings, anything else = `'error'`, which
 * `isRunFailed` treats as a run failure) gives no third code to reach it
 * with. `main()`'s own doc comment carries the full reasoning at the exact
 * site it applies.
 *
 * Optional `PREMISE_FILE`: when set, names a local brief/PR
 * body file whose `Premise:` block is re-asserted against current on-disk
 * state, mirroring `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts --premise`'s
 * file-read + assertion semantics (same `parsePremiseBlock`/`checkPremises`
 * pair, same three assertion kinds, paths resolved relative to this
 * process's cwd — the repo under check, since this bin never `chdir`s). A
 * failed pin is folded into this check's own findings, additively: it never
 * suppresses or replaces the existing forge-derived readiness predicates
 * above. Unset, behavior is byte-identical to before this task. **Inert
 * only on the off-task-branch, no-argument bypass:** `main()`'s bypass exits
 * before `checkPremiseReassertion` is ever called, so a `PREMISE_FILE` set
 * there is silently a no-op, not an error — the same bypass every
 * forge-derived predicate above already takes. On the `<tranche> <n>`
 * argument path (issue-661, O2), `PREMISE_FILE` runs exactly as it does on
 * a real task branch — same `runTrancheMode` call, same order.
 *
 * scope: full — reads the live forge, not the local diff.
 */

import { isEntryPoint } from '@harness/kernel/gates/checks/entry-point'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { promisify } from 'node:util'
import { checkIssueRationale, isVibeSingleIssue } from '../../tools/task-contract/issue-validation'
import { fetchOpenIssuesByLabel } from '../../tools/task-contract/forge/fetch-open-issues'
import { parseTaskBranchIdentity } from '../../tools/task-contract/task-branch-identity'
import type { Task } from '../../tools/task-contract/tranche-types'
import {
  checkDispatchReadiness,
  type DispatchBlockerClass,
  type DispatchConflictsWithFact,
  type DispatchDependsOnFact,
  type DispatchGateInput,
  issueReadFailedMessage
} from '../../tools/dispatch-gate'
import { ghNamedRepository, readTaskIssue, type TaskIssueRead } from '../../tools/task-issue-read'
import { fetchForgeFactsByIssue } from '../../tools/task-contract/forge/fetch-forge-facts'
import { parseRationaleDeps } from '../../tools/task-contract/forge/parse-rationale-deps'
import { resolveDuplicateTasks } from '../../tools/task-contract/forge/list-tasks'
import { resolvePriorTrancheArchival } from '../../tools/prior-tranche-archival'
import { createForgeSource } from '../../tools/sources/forge-adapter.js'
import { CHECK_SCHEMA_VERSION, emitCheckError } from '@harness/kernel/gates/checks/contract'
import { resolveTrustedPrincipals } from '../../integration/config/compose'
import {
  exitOnIncompleteForgeSnapshot,
  ForgeSnapshotIssueNotFoundError,
  snapshotIssue
} from '@harness/kernel/adapters/code-host/github/forge-snapshot'
import { containedAbs } from '@harness/kernel/gates/ops'
import { dependsOnFactFromEdge, type EdgeFactsSubset, type EdgeTaskRef, resolveEdge } from '../../tools/edge-resolve'
import { resolveSiblingConflictFacts } from '../sibling-conflict-facts'
import { reassertPremiseFile } from '../../tools/premise-reassert-logic'
import { warnOnUnreadPrincipals } from '../principals-refusal'

const CHECK_NAME = 'dispatch-readiness'

// No chdir: the only cwd-dependent work here is `git(...)` shelling out for
// the caller's own remote/branch, and the runner's spawn already inherits
// the caller's cwd — which IS the repo `vinaya check` is meant to evaluate.
// A chdir here previously pointed at wherever this SCRIPT lives (this
// monorepo from source, or the CLI's own install location once bundled),
// never the target repo — silently leaking this repo's own tranche/branch
// facts into whatever repo actually invoked the check.
const execFileAsync = promisify(execFile)

// Array-form execFileSync — no shell, so no injection surface even though
// today's arguments are fixed literals. `stdio: ['ignore', 'pipe', 'pipe']`
// is load-bearing, not cosmetic — see `check-coherence.ts`'s identical
// `git()` helper for the full reasoning: without it, an expected-and-caught
// git failure (e.g. `rev-parse --abbrev-ref HEAD` on an unborn HEAD) leaks
// raw non-JSON text onto this check's stderr, which the runner misreads as
// `status: 'error'` regardless of the real exit code.
function git(args: string[]): string {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    return ''
  }
}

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

async function resolveToken(): Promise<string | null> {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN
  try {
    const { stdout } = await execFileAsync('gh', ['auth', 'token'])
    const token = stdout.trim()
    return token.length > 0 ? token : null
  } catch {
    return null
  }
}

function currentBranch(): string {
  return process.env.BRANCH || git(['rev-parse', '--abbrev-ref', 'HEAD'])
}

function fail(message: string, prompt: string): never {
  emitCheckError({
    schema: CHECK_SCHEMA_VERSION,
    check: CHECK_NAME,
    severity: 'error',
    message,
    agent_recovery_prompt: prompt
  })
  process.exit(1)
}

/**
 * Re-asserts `PREMISE_FILE`'s `Premise:` pins against current on-disk state.
 * Additive to the forge-derived gate above — never a mode switch, never a
 * short-circuit: this runs regardless of `checkDispatchReadiness`'s own
 * verdict, and its own verdict never suppresses that one's findings either.
 * Returns `true` when the premise re-assertion holds (including the
 * `PREMISE_FILE` env var being unset — nothing to re-assert), `false` when it
 * failed and this check must exit non-zero.
 *
 * Thin `fs`/`process.env` wiring only — the decision logic (which errors to
 * emit for a missing file, zero pins, or a failed pin) lives in
 * `../premise-reassert-logic.ts`, unit-tested directly with fixtures. Mirrors
 * `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts`'s `runPremiseMode` semantics but
 * never calls `process.exit` itself: the caller decides the overall exit
 * code once every predicate (forge-derived and premise) has been evaluated
 * and reported.
 *
 * The per-pin `fileReader` passed to `checkPremises` is bounded by
 * `containedRealPath`, not `containedAbs` alone: a `Premise:` pin's `path`
 * field comes from the frozen, unmodified `parsePremiseBlock` grammar, which
 * imposes no containment of its own — an absolute path or a `..`-escaping
 * path in a pin is an arbitrary-file-read (`contains`/`absent`) or
 * arbitrary-file-fingerprint (`sha256`) oracle otherwise, and a path that is
 * lexically inside the root but textually names a SYMLINK whose target
 * resolves outside it is the same oracle again — `containedAbs` alone is a
 * pure `node:path` computation with no filesystem access, so it cannot see
 * that escape; `readFileSync` follows symlinks transparently. This check is
 * reachable from `PREMISE_FILE`, an adopter-wired env var that can point at
 * PR-author-controlled content on that same PR's own branch checkout
 * (mirroring how `PR_BODY_FILE` is wired elsewhere) — an author who controls
 * both the pin and the tree can commit a symlink alongside a malicious pin
 * in the same PR, so this is a real input, not a hypothetical one. No chdir
 * (see module doc comment), so `process.cwd()` is the correct containment
 * root. `checkPremises` itself and the pin grammar it parses are unchanged —
 * this only bounds what the wiring will read on a pin's behalf.
 */
function checkPremiseReassertion(): boolean {
  const premiseFile = process.env.PREMISE_FILE
  if (!premiseFile) return true

  const body = existsSync(premiseFile) ? readFileSync(premiseFile, 'utf8') : null
  const result = reassertPremiseFile(CHECK_NAME, premiseFile, body, (p) => {
    const real = containedRealPath(process.cwd(), p)
    if (real === null) return null
    try {
      return readFileSync(real, 'utf8')
    } catch {
      return null
    }
  })
  for (const error of result.errors) emitCheckError(error)
  return result.pass
}

/**
 * `containedAbs(root, p)`, then re-verified through the REAL (symlink-
 * resolved) path — matches `harness/processes/vinaya-strict/tools/self-host.ts`'s
 * `resolvesInsideRepo`, the same fix for the same escape class (a lexically-
 * safe path that resolves, through a symlink, to somewhere outside the
 * bound). Every failure shape — the lexical escape `containedAbs` already
 * refuses, a broken symlink, a missing file, or a real symlink escape —
 * collapses to the same `null`, which `checkPremiseReassertion` folds into
 * `checkPremises`'s existing "does not exist on disk" outcome. That
 * collapse is load-bearing, not incidental: it is what stops a `sha256` pin
 * on an escaping symlink from ever reaching the branch that would compute
 * and disclose the real target's digest in the failure message.
 */
function containedRealPath(root: string, p: string): string | null {
  const abs = containedAbs(root, p)
  if (abs === null) return null
  try {
    const real = realpathSync(abs)
    const realRoot = realpathSync(root)
    return real === realRoot || real.startsWith(realRoot + sep) ? real : null
  } catch {
    return null
  }
}

/**
 * The backlog Issue — from the run's forge snapshot in CI when it is the task
 * Issue, else through the tracker. The repository is the one `gh` was told to
 * act on, else this checkout's; neither asks the forge anything.
 */
async function fetchIssueJson(issueNumber: number): Promise<TaskIssueRead> {
  try {
    const fromSnapshot = snapshotIssue(issueNumber)
    if (fromSnapshot !== null) {
      return {
        outcome: 'read',
        issue: {
          number: fromSnapshot.number,
          state: fromSnapshot.state,
          body: fromSnapshot.body,
          labels: fromSnapshot.labels,
          milestone: null
        }
      }
    }
  } catch (err) {
    if (err instanceof ForgeSnapshotIssueNotFoundError) return { outcome: 'missing' }
    return { outcome: 'failed', error: err instanceof Error ? err.message : String(err) }
  }
  const repo = ghNamedRepository() ?? resolveRepo()
  if (!repo) return { outcome: 'failed', error: 'could not resolve owner/repo.' }
  return readTaskIssue(issueNumber, `${repo.owner}/${repo.repo}`)
}

/**
 * The Principal list the dispatch gate judges hand-closed edges against, or
 * `null` when its read failed: no Principal configured refuses the check
 * (one `error` line, exit 1); a failed read is one warning, and the caller
 * treats the gate's result as unknown, leaving its exit to the premise
 * re-assertion alone.
 */
function resolveGatePrincipals(): string[] | null {
  try {
    return resolveTrustedPrincipals()
  } catch (err) {
    warnOnUnreadPrincipals(CHECK_NAME, err)
    return null
  }
}

/**
 * The check-error lines for a prior-tranche archival resolution: one
 * `severity:infra` error naming the failed read when `infraFailure` is set,
 * none otherwise. A read that could not complete never passes the predicate.
 */
export function priorTrancheArchivalFindings(resolution: {
  infraFailure: string | null
}): Array<{ message: string; agent_recovery_prompt: string }> {
  if (resolution.infraFailure === null) return []
  return [
    {
      message: `dispatch-gate prior-tranche-archival ${resolution.infraFailure}`,
      agent_recovery_prompt:
        'Confirm `gh auth status` passes and the forge is reachable, then re-run this check. This is a read failure, not an archived or unarchived prior tranche.'
    }
  ]
}

/** The blockers that report a read that failed, so they say nothing about the task. */
const FAILED_READ_BLOCKERS: ReadonlySet<DispatchBlockerClass> = new Set<DispatchBlockerClass>([
  'issue-read-failed',
  'depends-on-read-failed'
])

/**
 * A blocker's message as this check prints it: a failed read is marked
 * `severity:infra` right after `dispatch-gate `, the only place the loop reads
 * the mark. Added here and not in `dispatch-gate.ts`, whose messages the second
 * readiness program prints too — the first-push gate lets a push go on when it
 * finds the mark in that program's output.
 */
function printedMessage(blockerClass: DispatchBlockerClass, message: string): string {
  return FAILED_READ_BLOCKERS.has(blockerClass)
    ? message.replace(/^dispatch-gate /, 'dispatch-gate severity:infra ')
    : message
}

/**
 * The gate's verdict on `input` plus the premise re-assertion, as the exit
 * code — the gate is skipped (its result unknown) when the Principal list
 * could not be read.
 */
function exitWithGateVerdict(
  input: Omit<DispatchGateInput, 'principalAllowlist'>,
  archival: { infraFailure: string | null } = { infraFailure: null }
): never {
  const principalAllowlist = resolveGatePrincipals()
  let ready = true
  for (const finding of priorTrancheArchivalFindings(archival)) {
    emitCheckError({ schema: CHECK_SCHEMA_VERSION, check: CHECK_NAME, severity: 'error', ...finding })
    ready = false
  }
  if (principalAllowlist !== null) {
    const result = checkDispatchReadiness({ ...input, principalAllowlist })
    if (!result.ready) {
      for (const detail of result.blockerDetails) {
        emitCheckError({
          schema: CHECK_SCHEMA_VERSION,
          check: CHECK_NAME,
          severity: 'error',
          message: printedMessage(detail.class, detail.message),
          agent_recovery_prompt: recoveryPromptFor(detail.class)
        })
      }
      ready = false
    }
  }

  // Additive, not a short-circuit: runs (and reports) regardless of the
  // forge-derived verdict above, and never suppresses it either — see
  // `checkPremiseReassertion`'s own doc comment.
  if (!checkPremiseReassertion()) ready = false

  process.exit(ready ? 0 : 1)
}

/**
 * `--issue <n>` gate: O2. Same `checkDispatchReadiness`
 * evaluation as the tranche path, sourced from a backlog Issue directly — no
 * topology row, no Milestone, `dependsOn`/`conflictsWith` parsed straight
 * off the Issue's own "Dependency rationale" field and optional (per O2)
 * rather than required. No prior-tranche-archival predicate applies (there
 * is no tranche); premise re-assertion still runs (`PREMISE_FILE`),
 * unchanged.
 */
async function runIssueMode(issueNumber: number): Promise<void> {
  const issueRead = await fetchIssueJson(issueNumber)
  if (issueRead.outcome === 'failed') {
    fail(
      printedMessage('issue-read-failed', issueReadFailedMessage('dispatch-gate', issueNumber, issueRead.error)),
      recoveryPromptFor('issue-read-failed')
    )
  }
  if (issueRead.outcome === 'missing') {
    fail(
      `dispatch-gate issue-existence: Issue #${issueNumber} does not resolve on the forge.`,
      'Confirm the Issue number is correct and `gh auth status` passes, then re-run `vinaya-check dispatch-readiness`.'
    )
  }
  const issueJson = issueRead.issue
  if (issueJson.labels.some((l) => l.name.startsWith('vinaya/tranche:'))) {
    fail(
      `dispatch-gate: Issue #${issueNumber} carries a vinaya/tranche:* label — it belongs to a tranche, not the tranche-less backlog path.`,
      'This Issue has a real tranche home — run this check on its tranche-shaped branch instead.'
    )
  }

  const repo = resolveRepo()
  if (!repo) {
    fail(
      'dispatch-gate severity:infra — could not resolve owner/repo.',
      'Set VINAYA_REPO=owner/repo, or confirm `git remote get-url origin` resolves to a GitHub URL, then re-run `vinaya-check dispatch-readiness`.'
    )
  }

  // A tranche-less Issue is a single fix: the rationale it owes omits the
  // tranche-only fields (`checkIssueRationale`'s `singleFix`). A vibe Issue
  // is a light record that owes only its Boundary (`light`), the same grading
  // its brief freezes under.
  const issueRationalePass =
    checkIssueRationale(issueJson.body, {
      singleFix: true,
      light: isVibeSingleIssue(issueJson.labels.map((l) => l.name))
    }).status !== 'fail'
  const { dependsOn: dependsOnIds, conflictsWith: conflictsWithIds } = parseRationaleDeps(issueJson.body)

  const taskById = new Map<string, EdgeTaskRef>()
  const factsByTaskId = new Map<string, EdgeFactsSubset>()
  const dependsOn: DispatchDependsOnFact[] = await Promise.all(
    dependsOnIds.map(async (dep) => {
      const r = await resolveEdge(dep, taskById, factsByTaskId, repo)
      return dependsOnFactFromEdge(dep, r)
    })
  )
  const conflictsWith: DispatchConflictsWithFact[] = await Promise.all(
    conflictsWithIds.map(async (c) => {
      const r = await resolveEdge(c, taskById, factsByTaskId, repo)
      return { id: c, issue: r.issue, openOrInFlight: r.open }
    })
  )

  const task: Task = {
    id: String(issueNumber),
    title: '',
    issue: issueNumber,
    projects: [],
    dependsOn: dependsOnIds,
    conflictsWith: conflictsWithIds,
    rationaleMarkdown: ''
  }

  exitWithGateVerdict({
    trancheSlug: `issue-${issueNumber}`,
    task,
    issue: { number: issueNumber, state: issueJson.state === 'OPEN' ? 'open' : 'closed' },
    issueRationalePass,
    dependsOn,
    conflictsWith,
    priorTask: null,
    priorTrancheArchival: []
  })
}

/**
 * O2 (issue-661) — the tranche-mode predicate assembly, unchanged, now
 * reachable two ways: off the current branch's own `task/<tranche>/<n>`
 * identity (`main`'s default path), or off a tranche/task named directly by
 * argument (`main`'s `<tranche> <n>` positional path) — same function,
 * same predicates, same output either way, never a second copy (Traps to
 * avoid: "the check already mirrors [the standalone gate script]; add the
 * argument to the same input assembly").
 */
async function runTrancheMode(trancheSlug: string, taskId: string): Promise<void> {
  const repo = resolveRepo()
  if (!repo) {
    fail(
      'dispatch-gate severity:infra — could not resolve owner/repo.',
      'Set VINAYA_REPO=owner/repo, or confirm `git remote get-url origin` resolves to a GitHub URL, then re-run `vinaya-check dispatch-readiness`.'
    )
  }

  const source = createForgeSource({ owner: repo.owner, repo: repo.repo })
  let tranche: Awaited<ReturnType<typeof source.getTranche>>
  try {
    tranche = await source.getTranche(trancheSlug)
  } catch (err) {
    fail(
      `dispatch-gate severity:infra — could not derive tranche "${trancheSlug}" from the forge: ${(err as Error).message}`,
      'Confirm `gh auth status` passes and the tranche has a Milestone + labeled Issues on the forge, then re-run this check.'
    )
  }

  // Facts are read per Issue: a re-cut task leaves a closed not-planned Issue
  // beside its open one under one task number, and the two must not collide.
  const byIssue = await fetchForgeFactsByIssue({
    owner: repo.owner,
    repo: repo.repo,
    tranche: trancheSlug,
    tasks: tranche.tasks.map((t) => ({ id: t.id, issue: t.issue }))
  })
  if (byIssue.unavailable) {
    fail(
      `dispatch-gate severity:infra — the forge facts query for tranche "${trancheSlug}" failed: ${byIssue.reason ?? 'no reason given'}`,
      'Confirm `gh auth status` passes and the forge is reachable, then re-run this check. This is a read failure, not a missing Issue.'
    )
  }

  const { tasks: resolvedTasks, conflicts } = resolveDuplicateTasks(
    tranche.tasks,
    (n) => byIssue.facts.get(n)?.issueState === 'open'
  )
  const duplicate = conflicts.find((c) => c.id === taskId)
  if (duplicate) {
    fail(
      `dispatch-gate row-existence: task number "${taskId}" is claimed by ${duplicate.issues.length} open Issues in tranche "${trancheSlug}": ${duplicate.issues.map((n) => `#${n}`).join(', ')}.`,
      `Ask the Planner to close the superseded Issue as not planned (or re-number it) so task ${taskId} has exactly one open Issue, then re-run this check.`
    )
  }

  const task = resolvedTasks.find((t) => t.id === taskId)
  if (!task) {
    fail(
      `dispatch-gate row-existence: task "${taskId}" is not present in tranche "${trancheSlug}"'s forge-derived task list.`,
      'Confirm the branch name matches a real, forge-registered task id, or wait for the Planner to open the task Issue before re-running.'
    )
  }

  // Facts keyed by task id for the edge resolver, from each id's winning Issue.
  const factsByTaskId = new Map<string, EdgeFactsSubset>()
  for (const t of resolvedTasks) {
    const f = t.issue !== null ? byIssue.facts.get(t.issue) : undefined
    if (f) factsByTaskId.set(t.id, f)
  }

  const token = (await resolveToken()) ?? ''
  const openIssuesBySlug = await fetchOpenIssuesByLabel([trancheSlug], repo.owner, repo.repo, token, (reason) =>
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: 'warning',
      message: `the open Issues of tranche "${trancheSlug}" could not be read (${reason ?? 'reason withheld'}), so the Issue rationale and sibling conflicts were not checked.`,
      agent_recovery_prompt: 'Confirm `gh auth status` passes and the forge is reachable, then re-run the check.'
    })
  )
  const openIssues = openIssuesBySlug.get(trancheSlug) ?? []

  const issueFacts = task.issue !== null ? byIssue.facts.get(task.issue) : undefined
  const issue =
    task.issue !== null && issueFacts
      ? { number: task.issue, state: (issueFacts.issueState === 'closed' ? 'closed' : 'open') as 'open' | 'closed' }
      : null

  // Rationale is only checkable when the issue's body is available — the
  // OPEN-issues-by-label fetch is the only forge primitive this check has for
  // issue bodies. A closed issue's body is unavailable through it; defaulting
  // to pass in that case is a scoped decision (see module doc comment / PR body).
  const openIssueMatch = task.issue !== null ? openIssues.find((i) => i.number === task.issue) : undefined
  const issueRationalePass = openIssueMatch ? checkIssueRationale(openIssueMatch.body).status !== 'fail' : true

  const taskById = new Map(resolvedTasks.map((t) => [t.id, t]))

  const dependsOn: DispatchDependsOnFact[] = await Promise.all(
    task.dependsOn.map(async (dep) => {
      const r = await resolveEdge(dep, taskById, factsByTaskId, repo)
      return dependsOnFactFromEdge(dep, r)
    })
  )
  const ownConflictFacts: DispatchConflictsWithFact[] = await Promise.all(
    task.conflictsWith.map(async (c) => {
      const r = await resolveEdge(c, taskById, factsByTaskId, repo)
      return { id: c, issue: r.issue, openOrInFlight: r.open }
    })
  )
  // An edge a sibling names is present too — read from the same open-Issue
  // listing, through the reader the write gate shares. Backlog (tranche-less)
  // mode keeps reading only the Issue's own list: it has no tranche label to
  // list siblings by.
  const siblingConflictFacts = await resolveSiblingConflictFacts(task, openIssues, ownConflictFacts, (edge) =>
    resolveEdge(edge, taskById, factsByTaskId, repo)
  )
  const conflictsWith: DispatchConflictsWithFact[] = [...ownConflictFacts, ...siblingConflictFacts]

  const archival = await resolvePriorTrancheArchival(task.projects, trancheSlug, repo)

  exitWithGateVerdict(
    {
      trancheSlug,
      task,
      issue,
      issueRationalePass,
      dependsOn,
      conflictsWith,
      priorTask: null,
      priorTrancheArchival: archival.facts
    },
    archival
  )
}

/**
 * O2 (issue-661) — a tranche and task number given directly as `<tranche>
 * <n>` positional args, mirroring `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts`'s
 * own `<tranche> <n>` grammar (never a second one), so a Planner parked on
 * `main` — or any branch — can still evaluate a specific task, not only
 * from that task's own checked-out branch.
 */
function parseTrancheTaskArgs(argv: string[]): { tranche: string; taskId: string } | null {
  const [tranche, taskId] = argv
  return tranche && taskId && !tranche.startsWith('--') ? { tranche, taskId } : null
}

async function main(): Promise<void> {
  exitOnIncompleteForgeSnapshot(CHECK_NAME)
  const argsRef = parseTrancheTaskArgs(process.argv.slice(2))
  if (argsRef) {
    await runTrancheMode(argsRef.tranche, argsRef.taskId)
    return
  }

  const branch = currentBranch()
  const ref = parseTaskBranchIdentity(branch)
  if (!ref) {
    // O2 (issue-661): off a task branch, with no tranche/task named by
    // argument either, there is genuinely nothing to evaluate — reported as
    // a visible finding rather than the silent, unqualified pass this used
    // to print.
    //
    // **Known gap, escalated (severity:strategy; see PR body's Decisions
    // section):** this still exits `0`. `contract.ts`'s own documented
    // exit-code table (0 = pass, 1 = findings, anything else = `'error'`)
    // gives a check's own exit code no way to reach the runner's
    // `status: 'skipped'` outcome — today that status is produced ONLY by
    // the runner's own pre-spawn `shouldSkip` gate (`runner.ts`), decided
    // from static `CheckSpec` fields before this process is even spawned;
    // nothing lets a running check ask for it from inside its own process.
    // Manufacturing a third exit code the documented contract does not
    // sanction is exactly what Traps to avoid forbids ("an exit code the
    // runner treats as failure") — `checks/runner.ts` would read it as
    // `'error'`, which IS treated as a failure (`commands/check.ts`'s
    // `isRunFailed`), the opposite of what O2 wants.
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: 'warning',
      message: `dispatch-readiness: off a task branch ('${branch}'), so there is nothing to check here.`,
      agent_recovery_prompt:
        'Run this check from a task/<tranche>/<n> or task/issue-<n> branch, or name the task directly: check-dispatch-readiness <tranche> <n>.'
    })
    process.exit(0)
  }

  // O2: a backlog Issue with no tranche — resolved
  // straight from the Issue itself, no topology lookup.
  if (ref.kind === 'issue') {
    await runIssueMode(ref.issueNumber)
    return
  }

  await runTrancheMode(ref.tranche, ref.taskId)
}

/**
 * Never a wildcard `default: return 'generic advice'` — the trap this task
 * exists to close. `default` calls `assertNeverBlockerClass`, so
 * `DispatchBlockerClass` gaining a member with no `case` here fails
 * typecheck instead of silently routing that new blocker to the wrong
 * advice (a live incident: a new self-dependency class fell through
 * to "close the dependency," which is impossible for a self-edge).
 */
export function recoveryPromptFor(blockerClass: DispatchBlockerClass): string {
  switch (blockerClass) {
    case 'internal-self-dependency':
      return 'This is an INTERNAL parser-bug report, not a real dispatch gate — a task cannot depend on itself, so there is nothing here to wait for or resolve. Do NOT work around it and do NOT skip the hook. Report it upstream, and re-run once the rationale text is corrected or the parser fix ships.'
    case 'issue-existence':
      return 'This task has no resolvable Issue yet. Wait for the Planner to cut the Issue (or fix the phantom reference in the topology), then re-run `vinaya-check dispatch-readiness`.'
    case 'issue-read-failed':
      return "The forge could not be read for this task's Issue, so whether it exists is unknown — this is not a claim that the Issue is missing. Re-run `vinaya-check dispatch-readiness` once the forge answers; if it keeps failing, check forge access (network, rate limit, credentials)."
    case 'rationale':
      return "The task's Issue fails the rationale gate. Ask the Planner to complete the eight-field rationale on the Issue body, then re-run `vinaya-check dispatch-readiness`."
    case 'depends-on-unresolvable':
      return 'A declared dependency edge could not be resolved to any tranche/task/Issue — check the tranche slug and task id in the edge text, then re-run `vinaya-check dispatch-readiness`.'
    case 'depends-on-not-merged':
      return 'A declared dependency is not merged yet. Do not start this task — wait for the named dependency PR to merge, then re-run `vinaya-check dispatch-readiness`.'
    case 'depends-on-read-failed':
      return 'The forge could not be read for a declared dependency, so its merge status is unknown — this is a transient read failure, not a claim that the dependency is unmerged. Retry `vinaya-check dispatch-readiness`; if it keeps failing, check forge access (network, rate limit, credentials) rather than waiting on the dependency.'
    case 'conflicts-with':
      return 'A declared conflicting task has an open or in-flight PR. Wait for it to merge before continuing, then re-run `vinaya-check dispatch-readiness`.'
    case 'prior-tranche-archival':
      return "This project's previous tranche is not archived. Ask the Tranche Archivist to run first, then re-run `vinaya-check dispatch-readiness`."
    default:
      return assertNeverBlockerClass(blockerClass)
  }
}

function assertNeverBlockerClass(x: never): never {
  throw new Error(`Unhandled DispatchBlockerClass: ${JSON.stringify(x)}`)
}

// Guarded so this module can be imported by unit tests without executing the
// check. Spawned as a bin (the only way it runs for real) this is still true.
if (isEntryPoint(import.meta.url, 'check-dispatch-readiness')) {
  main()
}
