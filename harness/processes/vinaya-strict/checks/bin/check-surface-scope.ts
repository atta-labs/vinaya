#!/usr/bin/env bun

/**
 * Core check: surface-scope. A task-branch PR may change a file beyond its
 * own Issue's declared `## Surface` — one crossing an `out:` glob, or
 * matching no `in:` glob — only when the pull request body records it: the
 * review-loop driver writes every such path into the body's
 * `VINAYA:BEYOND-SURFACE` block on each body write, and this check fails
 * naming the first changed path that is beyond the Surface and not listed
 * there. A beyond-Surface change is therefore never hidden: the body names
 * it, the reviewers review it, and an unrecorded one is caught here.
 *
 * `scope: diff` — a branch's own changed-file list decides this, the same
 * `git diff --name-only <base>...HEAD` every sibling diff-scoped adapter
 * here uses (`single-plan-pr`, `closes-n`, …), kept only where the path's
 * content at HEAD also differs from that base (`git diff --name-only <base>
 * HEAD`): a path the branch holds exactly as the base does is no change of
 * the task's, so a branch level with the default branch never trips the
 * protected-path rule. When that second read fails, the list is used
 * unfiltered. `requiresOpenPr`: the record
 * lives in the pull request body (`PR_BODY`, or the file `PR_BODY_FILE`
 * names), which exists only once the pull request is open, so the local
 * hooks skip this check and CI, which passes the body, runs it.
 *
 * Dormant, never blocking, for exactly ONE reason: the branch is not a task
 * branch at all (`taskBranchTopologyFields` returns `null`) — O7 binds a
 * "task-branch PR", so a non-task branch (a `changeset-release/*` bot PR, a
 * one-off `chore/*` branch) is categorically outside this check's scope,
 * the same posture `check-branch-topology.ts`'s identical `!fields` guard
 * already takes for the sibling gate. This is a scope boundary, not a
 * loophole: a task's Developer is bound (`roles/developer.md` entry gate
 * item 6, and the `first-push-dispatch` push-time gate) to use the real
 * `task/<tranche>/<n>` branch name, so renaming a real task's branch to
 * dodge this check would trip that gate first. Security review flagged
 * this path as fail-open alongside three others; Principal ruling: leave
 * THIS one dormant — flipping it to a refusal would fail two branches
 * already open on the forge that predate this gate entirely
 * (two real branches predating this gate, neither a task branch),
 * and deciding otherwise is the same
 * cutover-by-number call `BRIEF_SECTIONS_SINCE_ISSUE` already is — the
 * Principal's to make, not this task's. See the PR body/comments for the
 * report.
 *
 * Every OTHER resolution failure now REFUSES by name instead of passing
 * silently, per that same ruling: the repo/forge/Issue-number lookup
 * cannot be completed; the Issue's body cannot be fetched; the Issue
 * carries no well-formed `## Surface` (a malformed or below-cutover Surface
 * — `checkIssueBriefSections`/`task_issue_create`/`edit` already refuse a
 * malformed Surface at authoring time going forward, so a task-branch PR
 * reaching this check with one is either pre-cutover or a hole in that
 * upstream gate, and either way "cannot determine scope" is not a pass);
 * or the Issue's `## Surface` declares an `out:` line that resolves to zero
 * globs. An author with a genuinely Surface-less task gets a named refusal
 * naming what would satisfy it, never a green tick.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  checkSurfaceScope,
  parseIssueSurface,
  recordedBeyondSurfacePaths
} from '../../tools/task-contract/issue-validation'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  GENERATED_OUTPUT_REPLAY_BUDGET_MS,
  TRUSTED_HELPER_SOURCES,
  type verifyBranchGeneratedOutputs
} from '../../tools/task-contract/generated-output'

const GENERATOR_MODULE = 'harness/processes/vinaya-strict/tools/task-contract/generated-output.ts'

/** The base's file at `path` from a git object, or `null` when the base holds none. */
function baseSource(baseRef: string, path: string): string | null {
  try {
    return execFileSync('git', ['show', `${baseRef}:${path}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024
    })
  } catch {
    return null
  }
}

/**
 * The generated-output verifier as the default branch holds it, read from a git object and loaded from a
 * scratch source layout: the verifier and the helper programs it loads are written from the base's git objects
 * at their repository-relative paths, so the verifier finds exactly those helpers, and the branch's own copies
 * never decide what bytes are authentic. Their packages resolve from this repository's installed dependencies,
 * linked in read-only use. `null` (no exemption) when the base holds no such module or it cannot be loaded.
 */
async function loadBaseVerifier(baseRef: string): Promise<{
  verify: typeof verifyBranchGeneratedOutputs
  cleanup: () => void
} | null> {
  const source = baseSource(baseRef, GENERATOR_MODULE)
  if (source === null) return null
  const dir = mkdtempSync(join(tmpdir(), 'base-generated-output-'))
  const cleanup = (): void => rmSync(dir, { recursive: true, force: true })
  try {
    const file = join(dir, GENERATOR_MODULE)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
    for (const helper of TRUSTED_HELPER_SOURCES) {
      const text = baseSource(baseRef, helper)
      if (text === null) continue
      mkdirSync(dirname(join(dir, helper)), { recursive: true })
      writeFileSync(join(dir, helper), text)
    }
    // The installed dependencies of the repository this executable belongs to; the helpers resolve their packages
    // here. The path is counted from this file's place in that repository, which only a default branch holding the
    // verifier has, so it is computed here and never while the module loads.
    const installed = join(import.meta.dirname, '..', '..', '..', '..', '..', 'node_modules')
    if (existsSync(installed)) symlinkSync(realpathSync(installed), join(dir, 'node_modules'))
    const loaded = (await import(file)) as { verifyBranchGeneratedOutputs?: typeof verifyBranchGeneratedOutputs }
    if (!loaded.verifyBranchGeneratedOutputs) {
      cleanup()
      return null
    }
    return { verify: loaded.verifyBranchGeneratedOutputs, cleanup }
  } catch (err) {
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: 'warning',
      message: `surface-scope: the base's generated-output verifier could not be loaded, so no generated path is exempt: ${(err as Error).message}`,
      agent_recovery_prompt:
        "Make the default branch's generated-output module loadable, or put every path a generated commit changed into the pull request body's `VINAYA:BEYOND-SURFACE` block — then re-run `vinaya-check surface-scope`."
    })
    cleanup()
    return null
  }
}
import { parseTaskBranchIdentity } from '../../tools/task-contract/task-branch-identity'
import { createForgeSource } from '../../tools/sources/forge-adapter.js'
import { exitOnIncompleteForgeSnapshot, snapshotIssue } from '@harness/kernel/adapters/code-host/github/forge-snapshot'
import { CHECK_SCHEMA_VERSION, emitCheckError } from '@harness/kernel/gates/checks/contract'

const CHECK_NAME = 'surface-scope'

function git(args: string[]): string {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    return ''
  }
}

function changedFiles(base: string): string[] {
  // A moved file lists its old name too, and no name is quoted: a protected file cannot leave unseen.
  return git(['diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`])
    .split('\0')
    .filter(Boolean)
}

/** Paths whose content at HEAD differs from `base`, or `null` when git cannot answer — never an empty list standing in for a failed read. */
function pathsDifferingFromBase(base: string): Set<string> | null {
  try {
    const out = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return new Set(out.split('\0').filter(Boolean))
  } catch {
    return null
  }
}

/** Same shape every other check-bin adapter here resolves the repo with — see `check-branch-topology.ts`'s identical helper. */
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

/** The task Issue's body — from the run's forge snapshot in CI, else `gh issue view`; `null` when it cannot be read. */
function fetchIssueBody(issue: number): string | null {
  try {
    const fromSnapshot = snapshotIssue(issue)
    if (fromSnapshot !== null) return fromSnapshot.body
    const out = execFileSync('gh', ['issue', 'view', String(issue), '--json', 'body'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return (JSON.parse(out) as { body: string }).body
  } catch {
    return null
  }
}

/** The pull request body CI passes in, from `PR_BODY` or the file `PR_BODY_FILE` names; `''` when neither is set. */
function resolvePrBody(): string {
  if (process.env.PR_BODY) return process.env.PR_BODY
  if (process.env.PR_BODY_FILE) {
    try {
      return readFileSync(process.env.PR_BODY_FILE, 'utf8')
    } catch {
      return ''
    }
  }
  return ''
}

/** Emits one refusal and exits 1 — the shared shape every named resolution-failure path below uses. */
function refuse(message: string, agent_recovery_prompt: string): never {
  emitCheckError({
    schema: CHECK_SCHEMA_VERSION,
    check: CHECK_NAME,
    severity: 'error',
    message: `surface-scope: ${message}`,
    agent_recovery_prompt
  })
  process.exit(1)
}

async function main(): Promise<void> {
  exitOnIncompleteForgeSnapshot(CHECK_NAME)
  const branch = process.env.BRANCH || git(['rev-parse', '--abbrev-ref', 'HEAD'])
  const ref = parseTaskBranchIdentity(branch)
  if (!ref) process.exit(0)

  // O2: a backlog Issue's `<n>` IS the Issue — no
  // tranche topology lookup needed to find which Issue's `## Surface`
  // applies.
  if (ref.kind === 'issue') {
    await checkAgainstIssue(ref.issueNumber)
    return
  }

  const fields = ref

  const repo = resolveRepo()
  if (!repo) {
    refuse(
      `branch \`${branch}\` names a task, but this repository's owner/repo could not be resolved from \`VINAYA_REPO\` or \`git remote get-url origin\` — cannot look up which Issue's Surface bounds this PR.`,
      'Set VINAYA_REPO=owner/repo, or confirm `git remote get-url origin` resolves to a GitHub URL, then re-run `vinaya-check surface-scope`.'
    )
  }

  let issue: number | null = null
  try {
    const source = createForgeSource({ owner: repo.owner, repo: repo.repo })
    const topology = await source.getTranche(fields.tranche)
    const task = topology?.tasks.find((t) => t.id === fields.taskId) ?? null
    issue = task?.issue ?? null
  } catch (err) {
    refuse(
      `could not reach the forge to resolve tranche \`${fields.tranche}\`'s topology: ${(err as Error).message}`,
      'Confirm `gh auth status` passes and the forge is reachable, then re-run `vinaya-check surface-scope`.'
    )
  }
  if (issue === null) {
    refuse(
      `no Issue number is recorded for task \`${fields.taskId}\` in tranche \`${fields.tranche}\`'s forge topology — cannot look up which Issue's Surface bounds this PR.`,
      'Confirm this task has a real forge Issue and that the topology row carries its number, then re-run `vinaya-check surface-scope`.'
    )
  }

  await checkAgainstIssue(issue)
}

/** Once `issue` is known (either resolved from a tranche's topology, or the branch's own backlog-Issue number), the rest of the check is identical. */
async function checkAgainstIssue(issue: number): Promise<void> {
  const body = fetchIssueBody(issue)
  if (body === null) {
    refuse(
      `could not fetch Issue #${issue}'s body via \`gh issue view\` — cannot read its \`## Surface\` section.`,
      'Confirm `gh auth status` passes and that the Issue exists, then re-run `vinaya-check surface-scope`.'
    )
  }

  const surface = parseIssueSurface(body)
  if (!surface.ok) {
    refuse(
      `Issue #${issue} carries no well-formed \`## Surface\` section (${surface.errors.join('; ')}) — this task's boundary cannot be determined, so its scope cannot be enforced.`,
      `Add a well-formed \`## Surface\` section (an \`in:\` glob list and an \`out:\` glob list) to Issue #${issue} via \`task_issue_edit\`, which re-validates it, then re-run \`vinaya-check surface-scope\`.`
    )
  }
  if (surface.value.out.length === 0) {
    refuse(
      `Issue #${issue}'s \`## Surface\` \`out:\` line resolves to zero globs — an empty boundary is not an enforceable one.`,
      `Add at least one real \`out:\` glob to Issue #${issue}'s \`## Surface\` via \`task_issue_edit\`, then re-run \`vinaya-check surface-scope\`.`
    )
  }

  const base = process.env.BASE_SHA || 'origin/main'
  let diffBase = base
  let files = changedFiles(base)
  if (files.length === 0) {
    diffBase = 'main'
    files = changedFiles(diffBase)
  }
  const differing = pathsDifferingFromBase(diffBase)
  if (differing !== null) files = files.filter((file) => differing.has(file))

  // Controller-generated output: the default branch's own list, a rerun of the
  // built-in generator over each generated commit's parent, and a path no other
  // commit touched. Anything else gets the ordinary judgment below.
  const generated = new Set<string>()
  const started = Date.now()
  const verifier = await loadBaseVerifier(diffBase)
  if (verifier !== null) {
    try {
      // The replay ends before the registered budget does, so a slow writer ends as a refusal this check
      // prints, never as a silent kill by the runner.
      const verified = verifier.verify({
        cwd: process.cwd(),
        baseRef: diffBase,
        deadlineMs: started + GENERATED_OUTPUT_REPLAY_BUDGET_MS - 60_000
      })
      for (const path of verified.exempt) generated.add(path)
      for (const refusal of verified.refusals)
        emitCheckError({
          schema: CHECK_SCHEMA_VERSION,
          check: CHECK_NAME,
          severity: 'warning',
          message: `surface-scope: generated output refused at ${refusal.sha}: ${refusal.reason}`,
          agent_recovery_prompt:
            "Regenerate that commit's output with the controller's built-in generator, or leave its paths out of the generated commit so the ordinary Surface judgment covers them."
        })
    } finally {
      verifier.cleanup()
    }
  }
  const result = checkSurfaceScope(files, surface.value, recordedBeyondSurfacePaths(resolvePrBody()), generated)
  if (!result.ok) {
    const v = result.violation
    if (v.reason === 'protected') {
      emitCheckError({
        schema: CHECK_SCHEMA_VERSION,
        check: CHECK_NAME,
        severity: 'error',
        message: `surface-scope: \`${v.path}\` is a protected administrative path and no \`in:\` glob of Issue #${issue}'s \`## Surface\` covers it — the task's Surface must name it; the pull request body's \`VINAYA:BEYOND-SURFACE\` record does not excuse it.`,
        agent_recovery_prompt:
          "Drop the change to that protected path from this PR, or have the Planner add the path to the task's `## Surface` `in:` list via `task_issue_edit` — then re-run `vinaya-check surface-scope`.",
        file: v.path
      })
      process.exit(1)
    }
    const beyond =
      v.reason === 'out'
        ? `falls inside Issue #${issue}'s \`## Surface\` \`out:\` glob \`${v.glob}\``
        : `matches no \`in:\` glob of Issue #${issue}'s \`## Surface\``
    emitCheckError({
      schema: CHECK_SCHEMA_VERSION,
      check: CHECK_NAME,
      severity: 'error',
      message: `surface-scope: \`${v.path}\` ${beyond}, and the pull request body's \`VINAYA:BEYOND-SURFACE\` block does not record it.`,
      agent_recovery_prompt:
        "Under the review loop the driver rewrites that block on every body write — call `refresh_evidence` or `update_pull_request_body` so it records the branch's current changes. Otherwise drop the change from this PR, or fix the Issue's own `## Surface` via `task_issue_edit` — then re-run `vinaya-check surface-scope`.",
      file: v.path
    })
    process.exit(1)
  }

  process.exit(0)
}

main()
