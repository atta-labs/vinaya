/**
 * A push the repository's pre-push hook refuses reaches the Developer as a
 * hook refusal carrying the failing test names; any other push failure carries
 * the push's own bounded error output. Real git, real hook, real remote.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  boundedPushOutput,
  pushBranchClassified
} from '@harness/workflow/loops/dev-review/standalone/dev-review-loop/developer-defaults.js'

const roots: string[] = []
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

function git(cwd: string, args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' })
}

function repoWithRemote(hook: string | null): { work: string } {
  const root = mkdtempSync(join(tmpdir(), 'push-hook-refusal-'))
  roots.push(root)
  const remote = join(root, 'remote.git')
  const work = join(root, 'work')
  execFileSync('git', ['init', '-q', '--bare', remote])
  execFileSync('git', ['init', '-q', work])
  git(work, ['config', 'user.email', 'a@b.c'])
  git(work, ['config', 'user.name', 'x'])
  git(work, ['config', 'core.hooksPath', join(root, 'hooks')])
  git(work, ['remote', 'add', 'origin', remote])
  git(work, ['commit', '-q', '--allow-empty', '-m', 'init'])
  if (hook !== null) {
    execFileSync('mkdir', ['-p', join(root, 'hooks')])
    const path = join(root, 'hooks', 'pre-push')
    writeFileSync(path, hook)
    chmodSync(path, 0o755)
  }
  return { work }
}

function caught(fn: () => void): Error {
  try {
    fn()
  } catch (err) {
    return err as Error
  }
  throw new Error('expected the push to fail')
}

describe('pushBranchClassified', () => {
  it('returns a failing pre-push hook as a hook refusal naming the failing tests', () => {
    const noise = Array.from({ length: 300 }, (_, i) => `(pass) suite > passing case ${i}`).join('\n')
    const { work } = repoWithRemote(
      `#!/bin/sh\necho "selected 2 of 9 test file(s)"\nsleep 1\ncat <<'OUT'\n${noise}\nOUT\necho "(fail) widget > renders the title" >&2\necho " 1 fail" >&2\nexit 1\n`
    )
    const err = caught(() => pushBranchClassified(work, 'task/x/1'))
    expect(err.name).toBe('PushHookRefusal')
    expect(err.message).not.toContain('git exit')
    const output = (err as unknown as { output: string }).output
    expect(output).toContain('(fail) widget > renders the title')
    expect(output).not.toContain('passing case 7')
    expect(output.split('\n').length).toBeLessThanOrEqual(40)
  })

  it('returns any other push failure with the git exit and its own error output', () => {
    const { work } = repoWithRemote(null)
    git(work, ['remote', 'set-url', 'origin', join(work, 'missing.git')])
    const err = caught(() => pushBranchClassified(work, 'task/x/1'))
    expect(err.name).not.toBe('PushHookRefusal')
    expect(err.message).toContain('git exit 128')
    expect(err.message.toLowerCase()).toContain('does not appear to be a git repository')
  })
})

describe('pushBranchClassified with large output', () => {
  it('reads a hook that prints more than the default buffer and still reports the failing test', () => {
    const { work } = repoWithRemote(
      `#!/bin/sh\nawk 'BEGIN { for (i = 0; i < 30000; i++) print "(pass) suite > passing case " i " padding padding padding padding padding" }'\necho "(fail) late > last failing test" >&2\nexit 1\n`
    )
    const err = caught(() => pushBranchClassified(work, 'task/x/1'))
    expect(err.name).toBe('PushHookRefusal')
    expect((err as unknown as { output: string }).output).toContain('(fail) late > last failing test')
  })
})

describe('boundedPushOutput', () => {
  it('keeps every failing test name when detail lines would fill the cap', () => {
    const block = (n: number) =>
      `(fail) suite > test ${n}\nerror: expect(received).toEqual(expected)\nExpected: 1\nReceived: 2\n`
    const out = boundedPushOutput(Array.from({ length: 30 }, (_, i) => block(i)).join(''), 'failing')
    for (let i = 0; i < 30; i++) expect(out).toContain(`(fail) suite > test ${i}\n`.trimEnd())
    expect(out.split('\n').length).toBeLessThanOrEqual(40)
  })

  it('redacts home paths and credentials per line and caps the size', () => {
    const out = boundedPushOutput(
      `(fail) a at /Users/someone/x.ts\n(fail) b token=abc123\n${'(fail) c\n'.repeat(100)}`,
      'failing'
    )
    expect(out).not.toContain('/Users/someone')
    expect(out).not.toContain('abc123')
    expect(out.split('\n').length).toBe(40)
  })
})

describe('pushBranchClassified and the code host outage', () => {
  const finding = (check: string, message: string): string =>
    JSON.stringify({ schema: 1, check, severity: 'error', message })
  const OUTAGE =
    'could not read the Issue comments: `gh api repos/o/r/issues/7/comments` failed\ngh: Service Unavailable (HTTP 503)'
  /** A pre-push hook that prints `stdout` and `stderr` the way the checks step does, then refuses. */
  const hookPrinting = (stdout: string, stderr: string): string =>
    `#!/bin/sh\ncat <<'OUT'\n${stdout}\nOUT\ncat >&2 <<'ERR'\n${stderr}\nERR\nexit 1\n`
  const refusalOf = (hook: string): { output: string; outage: boolean } => {
    const { work } = repoWithRemote(hook)
    const err = caught(() => pushBranchClassified(work, 'task/x/1')) as unknown as {
      name: string
      output: string
      outage: boolean
    }
    expect(err.name).toBe('PushHookRefusal')
    return err
  }

  it('marks a checks step whose every blocking finding is an outage', () => {
    const err = refusalOf(
      hookPrinting(
        `✗ task-issue-comments: fail (12ms)\n    error: ${OUTAGE.split('\n').join(' ')}`,
        finding('task-issue-comments', OUTAGE)
      )
    )
    expect(err.outage).toBe(true)
  })

  it('marks a push mode step that could not read the pull requests because of one', () => {
    const err = refusalOf(
      hookPrinting(
        '',
        'vinaya pre-push: refused — a storage push runs no tests, so it must first confirm that no pull request is open for task/x/1, and that read failed: Command failed: gh pr list --head task/x/1\ngh: Service Unavailable (HTTP 503)'
      )
    )
    expect(err.outage).toBe(true)
  })

  it('does not mark the same output with a real finding beside the outage', () => {
    const err = refusalOf(
      hookPrinting(
        '✗ task-issue-comments: fail (12ms)\n✗ body-bare-digits: fail (3ms)',
        `${finding('task-issue-comments', OUTAGE)}\n${finding('body-bare-digits', 'a bare number in the body')}`
      )
    )
    expect(err.outage).toBe(false)
  })

  it('does not mark an output with a failed test step, whatever else it shows', () => {
    const err = refusalOf(
      hookPrinting(
        '✗ task-issue-comments: fail (12ms)\n(fail) widget > renders the title',
        finding('task-issue-comments', OUTAGE)
      )
    )
    expect(err.outage).toBe(false)
  })

  it('leaves an advisory check out, so an advisory outage beside a real finding is no outage', () => {
    const err = refusalOf(
      hookPrinting(
        '✗ body-bare-digits: fail (3ms)\n✗ task-issue-comments: fail (12ms) — advisory',
        `${finding('body-bare-digits', 'a bare number in the body')}\n${finding('task-issue-comments', OUTAGE)}`
      )
    )
    expect(err.outage).toBe(false)
  })

  it('does not mark an output that carries the rate-limit wording', () => {
    const err = refusalOf(
      hookPrinting(
        '✗ task-issue-comments: fail (12ms)',
        finding('task-issue-comments', `${OUTAGE}\nGraphQL: API rate limit exceeded for user ID 1.`)
      )
    )
    expect(err.outage).toBe(false)
  })
})
