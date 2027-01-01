import { describe, expect, it } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCheckEnv } from '@harness/kernel/gates/checks/runner'
import { coreCheckRegistry } from './registry'

/**
 * Core parity: each core check's verdict agrees with its `bin/*` equivalent
 * on the same input. Covers brief-shape vs `bin/verify-brief.ts` — the case
 * §3/§9 name explicitly. Compares exit-code verdicts (pass/fail), not exact
 * message text — the two intentionally emit different shapes (JSON check
 * contract vs human text), by design (§2: "the existing bins do not honor
 * the error contract").
 */

// tests/checks -> tests -> cli -> apps -> repo root. This was `../../../../..`
// and pointed at `apps/vinaya/cli/...`: both correct in attalabs, where this
// file sat one directory deeper, and both stale after the extraction. A wrong
// path makes `bun <missing-file>` exit 1, which is why the bad-body case above
// kept passing — on a missing file rather than on the check's verdict.
const REPO_ROOT = join(import.meta.dir, '../../../..')
const CHECK_BIN = join(REPO_ROOT, 'harness/processes/vinaya-strict/checks/bin/check-brief-shape.ts')
const VERIFY_BRIEF = join(REPO_ROOT, 'harness/processes/vinaya-strict/checks/standalone/verify-brief.ts')

// A stale path is invisible to an exit-code comparison, so assert the targets
// exist before comparing verdicts.
for (const target of [CHECK_BIN, VERIFY_BRIEF]) {
  if (!existsSync(target)) throw new Error(`core-parity: target does not exist: ${target}`)
}

/** A fake `gh` on PATH whose `issue view` subcommand exits 1 printing `stderrText` — for exercising the fetch-failure branch of the Objectives comparison without a real network call. */
function fakeGhPath(stderrText: string, { listsTasks = false } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'core-parity-fake-gh-'))
  const gh = join(dir, 'gh')
  // The one-row task listing that confirms a "not found": answered only when the repository can be seen.
  const listing = listsTasks ? `case "$2" in repos/*/issues?per_page=1) echo '[]'; exit 0 ;; esac\n` : ''
  writeFileSync(gh, `#!/bin/sh\n${listing}echo '${stderrText}' 1>&2\nexit 1\n`)
  chmodSync(gh, 0o755)
  return `${dir}:${process.env.PATH}`
}

const TASK_BRIEF_CLOSING_500 = [
  'Closes #500',
  '',
  '**For:** Sonnet (test)',
  '**Project:** sample-core',
  '',
  '## Summary',
  '',
  'x',
  '',
  '## Pre-flight',
  '',
  'git worktree add .worktrees/task/iter/3 -b task/iter/3 origin/main',
  '',
  '## Technical surface map',
  '',
  '- `packages/core/src/foo.ts`',
  '',
  '## Test plan',
  '',
  'Test Plan: unit-tests-only',
  '',
  '## Documentation-update list',
  '',
  '- none',
  '',
  '## Stop conditions',
  '',
  '- Pre-flight failure.',
  '',
  '## Constraints',
  '',
  '**Autonomy:** Do not stop to ask clarifying questions.',
  '',
  '## Scope',
  '',
  'x',
  '',
  '**Tier:** 0'
].join('\n')

async function runExit(cmd: string[], env: Record<string, string>): Promise<number> {
  const proc = Bun.spawn(cmd, {
    env: { ...process.env, ...env },
    stdout: 'ignore',
    stderr: 'ignore',
    cwd: REPO_ROOT
  })
  return await proc.exited
}

describe('core-parity: brief-shape vs bin/verify-brief.ts', () => {
  it('agree (both fail) on a known-bad PR_BODY missing every required section', async () => {
    const badBody = 'Just a one-line PR body with no required sections.'
    const env = { PR_BODY: badBody, BRANCH: 'task/vinaya-cli-v1/3' }
    const [checkExit, binExit] = await Promise.all([
      runExit(['bun', CHECK_BIN], env),
      runExit(['bun', VERIFY_BRIEF], env)
    ])
    expect(checkExit).toBe(1)
    expect(binExit).toBe(1)
  })

  it('agree (both pass) when PR_BODY is empty — nothing to check', async () => {
    const env = { PR_BODY: '', BRANCH: 'task/vinaya-cli-v1/3' }
    const [checkExit, binExit] = await Promise.all([
      runExit(['bun', CHECK_BIN], env),
      runExit(['bun', VERIFY_BRIEF], env)
    ])
    expect(checkExit).toBe(0)
    expect(binExit).toBe(0)
  })

  // dev-review-loop-v1 task 1: on a non-task branch, the objectives checks
  // are the quick-lane rule — applying only when the body opts in with its
  // own `## Objectives` section. Neither entry point calls `gh` for this
  // case (no Issue to fetch), so this stays a pure, network-free agreement.
  it('agree (both fail) on a non-task branch whose opted-in `## Objectives` section is malformed', async () => {
    // Brief-shaped (>= 2 of the four markers `isBriefShaped` requires) so
    // neither entry point takes the non-brief bypass before reaching the
    // objectives quick lane.
    const badObjectivesBody = [
      '## Objectives',
      '',
      '1. wrong grammar — missing the `O` prefix.',
      '',
      '## Technical surface map',
      '',
      '- `packages/core/src/brief-validation.ts`',
      '',
      '## Stop conditions',
      '',
      '- Pre-flight failure.'
    ].join('\n')
    const env = { PR_BODY: badObjectivesBody, BRANCH: 'fix/x' }
    const [checkExit, binExit] = await Promise.all([
      runExit(['bun', CHECK_BIN], env),
      runExit(['bun', VERIFY_BRIEF], env)
    ])
    expect(checkExit).toBe(1)
    expect(binExit).toBe(1)
  })

  // A failed `gh issue view` must not be treated
  // uniformly — an Issue that genuinely doesn't resolve skips the comparison,
  // but any OTHER failure (network, auth, rate-limit) must hard-fail rather
  // than silently pass. Both entry points agree on both.
  it('agree (both pass) when the linked Issue genuinely does not resolve — skip, not a failure', async () => {
    const path = fakeGhPath('gh: Not Found (HTTP 404)', { listsTasks: true })
    const env = { PR_BODY: TASK_BRIEF_CLOSING_500, BRANCH: 'task/iter/3', PATH: path }
    const [checkExit, binExit] = await Promise.all([
      runExit(['bun', CHECK_BIN], env),
      runExit(['bun', VERIFY_BRIEF], env)
    ])
    expect(checkExit).toBe(0)
    expect(binExit).toBe(0)
  })

  it('agree (both fail) on a genuine fetch failure — never silently skipped', async () => {
    const path = fakeGhPath('gh: authentication failed')
    const env = { PR_BODY: TASK_BRIEF_CLOSING_500, BRANCH: 'task/iter/3', PATH: path }
    const [checkExit, binExit] = await Promise.all([
      runExit(['bun', CHECK_BIN], env),
      runExit(['bun', VERIFY_BRIEF], env)
    ])
    expect(checkExit).toBe(1)
    expect(binExit).toBe(1)
  })
})

describe('brief-shape reads the frozen brief through the tracker', () => {
  const PRINCIPALS_B64 = Buffer.from(JSON.stringify({ principals: ['owner'] })).toString('base64')
  const FROZEN = `<!-- vinaya:brief:v1 -->\nfrozen\n${TASK_BRIEF_CLOSING_500}`

  /** Runs the check with a `gh` that logs every request, answers the Principal read and rejects the rest. */
  async function runCheck(
    env: Record<string, string>,
    answers = ''
  ): Promise<{ exitCode: number; stderr: string; requests: string }> {
    const dir = mkdtempSync(join(tmpdir(), 'brief-shape-tracker-'))
    const log = join(dir, 'requests.log')
    writeFileSync(log, '')
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
case "$2" in repos/*/contents/vinaya.config.json) echo '${PRINCIPALS_B64}'; exit 0 ;; esac
echo "$*" >> '${log}'
${answers}
echo 'gh: Bad credentials (HTTP 401)' >&2
exit 1
`,
      { mode: 0o755 }
    )
    // What the check runner hands the check: only the baseline and the variables its entry declares.
    const declared = coreCheckRegistry().find((spec) => spec.name === 'brief-shape')?.env
    const proc = Bun.spawn(['bun', CHECK_BIN], {
      env: buildCheckEnv(declared, {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        PR_BODY: 'Closes #500',
        BRANCH: 'task/iter/3',
        GITHUB_REPOSITORY: 'atta-labs/vinaya',
        GITHUB_ACTIONS: 'false',
        VINAYA_FORGE_SNAPSHOT_DIR: '',
        ...env
      }),
      stdout: 'ignore',
      stderr: 'pipe',
      cwd: REPO_ROOT
    })
    const stderr = await new Response(proc.stderr).text()
    return { exitCode: await proc.exited, stderr, requests: readFileSync(log, 'utf8') }
  }

  it('grades the brief in the saved copy, asking the forge for nothing about the task', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-shape-saved-'))
    const save = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value))
    save('pull.json', { number: 9, body: 'Closes #500' })
    save('pull-comments.json', { number: 9, comments: [] })
    save('issue.json', { number: 500, state: 'OPEN', title: 't', body: 'no objectives', author: null, labels: [] })
    save('issue-comments.json', {
      number: 500,
      comments: [
        {
          body: FROZEN,
          url: 'https://github.com/atta-labs/vinaya/issues/500#issuecomment-1',
          author: { login: 'owner' },
          createdAt: '2026-01-01T00:00:00Z'
        }
      ]
    })
    const result = await runCheck({ GITHUB_ACTIONS: 'true', VINAYA_FORGE_SNAPSHOT_DIR: dir })
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
    expect(result.requests).toBe('')
  })

  it('sends nothing for a task the saved copy records as not found', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-shape-saved-missing-'))
    const save = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value))
    save('pull.json', { number: 9, body: 'Closes #500' })
    save('pull-comments.json', { number: 9, comments: [] })
    save('issue.json', { number: 500, notFound: true })
    const result = await runCheck({
      PR_BODY: TASK_BRIEF_CLOSING_500,
      GITHUB_ACTIONS: 'true',
      VINAYA_FORGE_SNAPSHOT_DIR: dir
    })
    expect(result.requests).toBe('')
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
  })

  it('fails on a rejected read, naming what it could not fetch', async () => {
    const result = await runCheck({})
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("could not fetch Issue #500's comments to grade the dispatched brief: ")
    expect(result.requests).toContain('issues/500/comments')
  })

  const NOT_FOUND = "echo 'gh: Not Found (HTTP 404)' >&2\nexit 1"
  const LISTING = 'case "$2" in repos/*/issues?per_page=1)'

  it('fails when the repository cannot be seen, after one further request', async () => {
    const result = await runCheck({}, NOT_FOUND)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("could not fetch Issue #500's comments to grade the dispatched brief: ")
    expect(result.stderr).toContain('the tasks of atta-labs/vinaya could not be read: gh: Not Found (HTTP 404)')
    expect(result.requests.trim().split('\n')).toHaveLength(2)
    expect(result.requests).toContain('api repos/atta-labs/vinaya/issues?per_page=1')
  })

  it('says it could not compare when the description is not found and the repository cannot be seen', async () => {
    const comments = JSON.stringify([
      {
        body: FROZEN,
        user: { login: 'owner' },
        html_url: 'https://github.com/atta-labs/vinaya/issues/500#issuecomment-1',
        created_at: '2026-01-01T00:00:00Z'
      }
    ])
    const dir = mkdtempSync(join(tmpdir(), 'brief-shape-comments-'))
    writeFileSync(join(dir, 'comments.json'), comments)
    const result = await runCheck(
      {},
      `case "$2" in */comments*) cat '${join(dir, 'comments.json')}'; exit 0 ;; esac\n${NOT_FOUND}`
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("could not fetch Issue #500's body to compare Objectives: ")
    expect(result.requests.trim().split('\n')).toHaveLength(3)
  })

  it('treats the task as missing once the repository is shown readable, with one further request per read', async () => {
    const result = await runCheck(
      { PR_BODY: TASK_BRIEF_CLOSING_500 },
      `${LISTING} echo '[]'; exit 0 ;; esac\n${NOT_FOUND}`
    )
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
    // The comments, the description, and one listing after each.
    expect(result.requests.trim().split('\n')).toHaveLength(4)
  })
})
