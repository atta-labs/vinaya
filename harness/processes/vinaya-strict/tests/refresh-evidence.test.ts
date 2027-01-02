import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pushedEvidenceMarker, refreshPrEvidence, type RefreshEvidenceDeps } from '../executing/refresh-evidence'
import { programFile } from '../tools/programs'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { devToolError } from '@harness/kernel/tools/dev-tools-server'
import { createActions, refreshEvidenceStep, type TaskInput } from '../executing/actions'

const deps = (stdout: string, status: number, calls: unknown[] = []): RefreshEvidenceDeps => ({
  worktreePath: '/wt',
  prNumber: () => 42,
  readHead: () => 'abc123',
  runCli: (entry, cwd, args) => {
    calls.push([entry, cwd, args])
    return { status, stdout, stderr: 'err' }
  }
})

describe('refreshPrEvidence', () => {
  test('runs the pr report program with --push <pr> in the worktree', () => {
    const calls: unknown[] = []
    const result = refreshPrEvidence(deps('Pushed VINAYA:EVIDENCE block to PR 42\n', 0, calls))
    expect(calls).toEqual([[programFile('pr-report'), '/wt', ['--push', '42']]])
    expect(result).toEqual({
      head: 'abc123',
      checksPassed: true,
      evidence: 'Pushed VINAYA:EVIDENCE block to PR 42\nerr'
    })
  })

  test('a red gate that still pushed returns checksPassed false', () => {
    expect(refreshPrEvidence(deps('Pushed VINAYA:EVIDENCE block to PR 42\n', 1)).checksPassed).toBe(false)
  })

  test('no push marker throws with the output', () => {
    expect(() => refreshPrEvidence(deps('refused', 1))).toThrow('pr report --push 42 failed:\nrefusederr')
    // A marker for another pull request is not this one's push.
    expect(() => refreshPrEvidence(deps('Pushed VINAYA:EVIDENCE block to PR 4\n', 0))).toThrow('failed')
  })
})

describe('the Evidence refresh step on a resumed round', () => {
  const stepFor = (head: () => string, base: () => string, writes: string[]) => {
    const runtimeDir = fixtureDir('refresh-evidence-')
    const task = {
      runtimeDir,
      issueNumber: 7,
      branch: 'task/t/7',
      worktreePath: '/wt',
      remoteHead: () => head(),
      bound: {
        readWorktreeHead: () => head(),
        findOpenPrForBranch: () => ({ number: 42, branch: 'task/t/7' }),
        readComparisonBase: () => base(),
        evidenceRetrySleep: () => {},
        refreshPrEvidence: () => {
          writes.push(head())
          return { head: head(), checksPassed: true }
        }
      }
    } as unknown as TaskInput
    return () => refreshEvidenceStep(task, { results: {} } as never)
  }

  test('a completed write is not repeated for the same head and comparison, and is for a changed one', async () => {
    const writes: string[] = []
    let head = 'h1'
    let base = 'b1'
    const run = stepFor(
      () => head,
      () => base,
      writes
    )
    expect(JSON.parse((await run()).stdout)).toMatchObject({ evidence: 'written' })
    expect(JSON.parse((await run()).stdout)).toMatchObject({ evidence: 'reused' })
    expect(writes).toEqual(['h1'])
    head = 'h2'
    expect(JSON.parse((await run()).stdout)).toMatchObject({ evidence: 'written' })
    base = 'b2'
    expect(JSON.parse((await run()).stdout)).toMatchObject({ evidence: 'written' })
    expect(writes).toEqual(['h1', 'h2', 'h2'])
  })

  test('a write that spent its attempts hands on evidence-not-written, with the same reason and detail as before', async () => {
    const requests: Array<{ reason: string; detail: string; cause?: string; error?: unknown }> = []
    const task = {
      runtimeDir: fixtureDir('refresh-evidence-cause-'),
      issueNumber: 8,
      branch: 'task/t/8',
      worktreePath: '/wt',
      remoteHead: () => 'h1',
      handoff: { pause: (request: (typeof requests)[number]) => requests.push(request) },
      bound: {
        readWorktreeHead: () => 'h1',
        findOpenPrForBranch: () => ({ number: 42, branch: 'task/t/8' }),
        readComparisonBase: () => 'b1',
        evidenceRetrySleep: () => {},
        refreshPrEvidence: () => {
          throw new Error('the forge refused the body edit')
        }
      }
    } as unknown as TaskInput
    const result = await refreshEvidenceStep(task, { results: {} } as never)
    expect(result.exitCode).toBe(1)
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ reason: 'infrastructure', cause: 'evidence-not-written' })
    expect(requests[0]?.detail).toContain('the forge refused the body edit')
    // No error rides along, so the retry budget this pause spends is as before.
    expect(requests[0]).not.toHaveProperty('error')
  })

  test('a write refused for the request limit hands on the refusal, so the pause waits for the reset', async () => {
    const requests: Array<{ cause?: string; error?: unknown }> = []
    const refusal = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)'
    const task = {
      runtimeDir: fixtureDir('refresh-evidence-limit-'),
      issueNumber: 9,
      branch: 'task/t/9',
      worktreePath: '/wt',
      remoteHead: () => 'h1',
      handoff: { pause: (request: (typeof requests)[number]) => requests.push(request) },
      bound: {
        readWorktreeHead: () => 'h1',
        findOpenPrForBranch: () => ({ number: 42, branch: 'task/t/9' }),
        readComparisonBase: () => 'b1',
        evidenceRetrySleep: () => {},
        refreshPrEvidence: () => {
          throw new Error(`pr report --push 42 failed:\n${refusal}`)
        }
      }
    } as unknown as TaskInput
    await refreshEvidenceStep(task, { results: {} } as never)
    expect(requests).toHaveLength(1)
    expect((requests[0]?.error as Error | undefined)?.message).toContain(refusal)
  })

  test('a red local gate or an unpushed head writes nothing', async () => {
    const writes: string[] = []
    const run = stepFor(
      () => 'h1',
      () => 'b1',
      writes
    )
    const red = await refreshEvidenceStep(
      { bound: {}, worktreePath: '/wt' } as unknown as TaskInput,
      {
        results: { 'run-mechanical-gates': { exitCode: 1 } }
      } as never
    )
    expect(JSON.parse(red.stdout)).toMatchObject({ evidence: 'skipped' })
    expect((await run()).exitCode).toBe(0)
  })

  test('Evidence is skipped when the worktree is judged before the local checks', async () => {
    const task = {
      bound: {
        protectedChangeRefusal: async () => ({
          ok: false as const,
          error: devToolError(
            'policy_refusal',
            'same_attempt',
            'not_started',
            'protected-path',
            'protected edit',
            'restore it'
          )
        }),
        refreshPrEvidence: () => {
          throw new Error('the report must not start')
        }
      }
    } as unknown as TaskInput
    const gate = await createActions(task)['harness.run-gates']!({ results: {} } as never)
    expect(gate).toMatchObject({ exitCode: 1, stdout: expect.stringContaining('protected edit') })
    const refresh = await refreshEvidenceStep(task, { results: { 'run-mechanical-gates': gate } } as never)
    expect(JSON.parse(refresh.stdout)).toEqual({ evidence: 'skipped', head: null })
  })
})

describe('the push marker', () => {
  test("is the line the CLI's pr report source prints after a push", () => {
    const source = readFileSync(resolve(import.meta.dir, '../tools/pr-report/bin/pr-report.ts'), 'utf8')
    const printed = [...source.matchAll(/process\.stdout\.write\(`(Pushed VINAYA:EVIDENCE[^`]*?)\$\{(\w+)\}\\n`\)/g)]
    expect(printed.length).toBe(1)
    const [, prefix] = printed[0] as RegExpMatchArray
    expect(`${prefix}42`).toBe(pushedEvidenceMarker(42))
  })
})
