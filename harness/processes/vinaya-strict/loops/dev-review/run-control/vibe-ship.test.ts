import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PlanDraft } from '@harness/workflow/tools/plan-draft/draft.js'
import { resolveRemoteDefaultBranch } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { runVibeShip, VIBE_WORKFLOW, type VibeShipDeps, vibeDraftName, WITHHELD_PLANNER_TOOLS } from './vibe-ship.js'

const FINGERPRINT = 'fp-reviewed'
const ISSUE = 42
const ISSUE_BODY = [
  '## Surface',
  '',
  'in: src',
  'out: docs',
  '',
  '## Test plan',
  '',
  '```',
  'bun test src/feature.test.ts → the feature test passes',
  '```',
  ''
].join('\n')
const BRIEF = [
  '**For:** an interactive coding agent',
  '**Project:** vinaya',
  '**Tier:** 1',
  '- PR title (exact): `Feat(src): The feature`',
  ''
].join('\n')

const tempDirs: string[] = []
const savedEnv: Record<string, string | undefined> = {}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
beforeAll(() => {
  // Every git call here, the library's included, reads a scratch identity and no machine-wide hook setting.
  const config = join(tempDir('vinaya-vibe-ship-gitconfig-'), 'config')
  writeFileSync(config, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n')
  for (const [key, value] of Object.entries({ GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' })) {
    savedEnv[key] = process.env[key]
    process.env[key] = value
  }
})
afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

type World = {
  remote: string
  main: string
  work: string
  runtime: string
  calls: string[]
  programCwds: Record<string, string>
  marks: string[][]
  deps: VibeShipDeps
  drafts: Map<string, { draft: PlanDraft; approved: boolean }>
}

/**
 * A bare remote on `main`, a main checkout left on another branch with a dirty
 * tracked file, and a linked worktree on the branch to ship, one commit ahead.
 */
function world(opts: { actor?: string; markFails?: boolean } = {}): World {
  const root = tempDir('vinaya-vibe-ship-')
  const remote = join(root, 'origin.git')
  const main = join(root, 'main')
  const work = join(root, 'work')
  git(root, 'init', '--bare', '-b', 'main', remote)
  git(root, 'clone', remote, main)
  writeFileSync(join(main, 'README.md'), 'readme\n')
  git(main, 'add', '.')
  git(main, 'commit', '-m', 'base')
  git(main, 'push', 'origin', 'main')
  git(main, 'switch', '-c', 'other')
  writeFileSync(join(main, 'README.md'), 'a change the person has not committed\n')
  git(main, 'worktree', 'add', '-b', 'feature/shine', work, 'main')
  mkdirSync(join(work, 'src'))
  writeFileSync(join(work, 'src', 'feature.ts'), 'export const shine = true\n')
  git(work, 'add', '.')
  git(work, 'commit', '-m', 'shine')
  // A commit on the remote default branch the person never pulled: the brief freezes from its tip.
  const upstream = join(root, 'upstream')
  git(root, 'clone', remote, upstream)
  writeFileSync(join(upstream, 'NEWS.md'), 'news\n')
  git(upstream, 'add', '.')
  git(upstream, 'commit', '-m', 'news')
  git(upstream, 'push', 'origin', 'main')

  const runtime = join(root, 'runtime')
  const calls: string[] = []
  const programCwds: Record<string, string> = {}
  const marks: string[][] = []
  const drafts = new Map<string, { draft: PlanDraft; approved: boolean }>()
  const draftOf = (name: string): PlanDraft =>
    ({
      schemaVersion: 1,
      tranche: name,
      revision: 'a'.repeat(40),
      reviewQuestionVersion: 'v1',
      singleIssue: true,
      tasks: [{ number: 1, issue: null, title: 'The feature', body: ISSUE_BODY, labels: ['vinaya/vibe'] }],
      scope: []
    }) as unknown as PlanDraft

  const deps: VibeShipDeps = {
    cwd: work,
    runtimeDir: () => runtime,
    remoteDefault: (cwd) => resolveRemoteDefaultBranch(cwd),
    ops: {
      readPlanDraft: (name) => {
        const stored = drafts.get(name)
        return stored ? { ok: true, draft: stored.draft, fingerprint: FINGERPRINT } : { ok: false, message: 'none' }
      },
      planReviewStatus: (name) =>
        ({
          ok: true,
          status: { approved: drafts.get(name)?.approved ?? false, openFindings: [] }
        }) as never,
      approvePlanReview: (input) => {
        calls.push(`approve ${input.tranche} ${input.fingerprint}`)
        return { ok: true } as never
      },
      publishPlan: async (input) => {
        calls.push(`publish ${input.tranche}`)
        return { ok: true, tasks: [{ task: 1, issue: ISSUE, url: null, alreadyPublished: false }], warnings: [] }
      }
    },
    dispatch: async (role, agent, _prompt, dispatchOpts) => {
      calls.push(`dispatch ${role} ${agent} withheld=${dispatchOpts.plannerSeat?.withheldTools.join(',')}`)
      drafts.set(vibeDraftName('feature/shine'), { draft: draftOf(vibeDraftName('feature/shine')), approved: true })
      return { failureReason: undefined } as never
    },
    plannerSeat: () => ({ command: 'serve', args: ['--seat', 'planner'], withheldTools: WITHHELD_PLANNER_TOOLS }),
    doctrineCommand: () => 'vinaya doctrine --role planner --print',
    readActor: () => opts.actor ?? 'principal-login',
    principals: () => ['principal-login'],
    runProgram: (name, args, cwd) => {
      calls.push(`program ${name} ${args[0]}`)
      programCwds[name] = cwd
      if (name === 'task-brief') {
        return {
          status: 0,
          stdout: `${BRIEF}\nhead=${git(cwd, 'rev-parse', 'HEAD')} detached=${git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')}\n`,
          stderr: ''
        }
      }
      if (name === 'pr-report') {
        const file = args[1] as string
        programCwds.body = readFileSync(file, 'utf8')
        return { status: 0, stdout: '', stderr: '' }
      }
      return { status: 0, stdout: 'https://example.test/pull/7\n', stderr: '' }
    },
    markSession: (workRef, workflow) => {
      marks.push([workRef, workflow])
      return opts.markFails
        ? { status: 1, stdout: '', stderr: 'no session run is live' }
        : { status: 0, stdout: '', stderr: '' }
    },
    out: () => {}
  }
  return { remote, main, work, runtime, calls, programCwds, marks, deps, drafts }
}

describe('vibe ship refuses an unfit branch, writing nothing', () => {
  const cases: [string, (w: World) => VibeShipDeps][] = [
    [
      'on the default branch',
      (w) => {
        git(w.main, 'checkout', '--', 'README.md')
        git(w.main, 'switch', 'main')
        return { ...w.deps, cwd: w.main }
      }
    ],
    [
      'with uncommitted tracked changes',
      (w) => {
        writeFileSync(join(w.work, 'src', 'feature.ts'), 'dirty\n')
        return w.deps
      }
    ],
    [
      'with no commit ahead',
      (w) => {
        git(w.work, 'reset', '--hard', 'main')
        return w.deps
      }
    ]
  ]
  for (const [name, arrange] of cases) {
    it(name, async () => {
      const w = world()
      const deps = arrange(w)
      const result = await runVibeShip({ agent: 'claude' }, deps)
      expect(result.kind).toBe('refused')
      expect(w.calls).toEqual([])
      expect(existsSync(w.runtime)).toBe(false)
    })
  }
})

describe('vibe ship drafts, stops, then ships on the Principal approval', () => {
  it('stops printing the fingerprint, the preview and the continuing command, then publishes and opens', async () => {
    const w = world()
    const first = await runVibeShip({ agent: 'codex' }, w.deps)
    expect(first.kind, first.message).toBe('stopped')
    expect(first.message).toContain(FINGERPRINT)
    expect(first.message).toContain('Title: The feature')
    expect(first.message).toContain('## Surface')
    expect(first.message).toContain(`vinaya vibe ship --approve ${FINGERPRINT}`)
    expect(w.calls).toEqual(['dispatch planner codex withheld=plan_approve,plan_publish'])

    const second = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(second.kind, second.message).toBe('opened')
    expect(second.message).toContain('https://example.test/pull/7')
    const draft = vibeDraftName('feature/shine')
    expect(w.calls.slice(1)).toEqual([
      `approve ${draft} ${FINGERPRINT}`,
      `publish ${draft}`,
      'program task-brief --issue',
      'program pr-report --write',
      'program pr create'
    ])
    // The brief froze from a detached checkout at the remote tip, since removed.
    const tip = git(w.main, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0]
    expect(existsSync(w.programCwds['task-brief'] as string)).toBe(false)
    expect(git(w.remote, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)).toBe(git(w.work, 'rev-parse', 'HEAD'))
    expect(w.programCwds.body).toContain(`Closes #${ISSUE}`)
    expect(w.programCwds.body).toContain('bun test src/feature.test.ts')
    expect(w.programCwds.body).toContain('<!-- VINAYA:EVIDENCE:START -->')
    // No checkout of the person's moved.
    expect(git(w.main, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('other')
    expect(readFileSync(join(w.main, 'README.md'), 'utf8')).toBe('a change the person has not committed\n')
    expect(git(w.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/shine')
    expect(w.marks).toEqual([[String(ISSUE), VIBE_WORKFLOW]])
    expect(tip).toBeDefined()
  })

  it('the brief preparation runs at the remote tip, detached', async () => {
    const w = world()
    const seen: string[] = []
    const runProgram = w.deps.runProgram
    w.deps.runProgram = (name, args, cwd) => {
      const result = runProgram(name, args, cwd)
      if (name === 'task-brief') seen.push(result.stdout)
      return result
    }
    await runVibeShip({ agent: 'claude' }, w.deps)
    await runVibeShip({ approve: FINGERPRINT }, w.deps)
    const tip = git(w.main, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0]
    expect(seen[0]).toContain(`head=${tip} detached=HEAD`)
  })

  it('a failed Log marking is printed and leaves the Issue and pull request in place', async () => {
    const w = world({ markFails: true })
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('opened')
    expect(result.message).toContain('Marking this session')
    expect(result.message).toContain('no session run is live')
    expect(result.message).toContain('https://example.test/pull/7')
  })

  it('a fingerprint other than the stored draft publishes nothing', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: 'fp-other' }, w.deps)
    expect(result.kind).toBe('refused')
    expect(w.calls.filter((c) => !c.startsWith('dispatch'))).toEqual([])
  })

  it('an identity off the Principal allowlist publishes nothing', async () => {
    const w = world({ actor: 'someone-else' })
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('someone-else')
    expect(w.calls.filter((c) => !c.startsWith('dispatch'))).toEqual([])
  })

  it('a draft the review did not approve publishes nothing', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const stored = w.drafts.get(vibeDraftName('feature/shine'))
    if (stored) stored.approved = false
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(w.calls.filter((c) => !c.startsWith('dispatch'))).toEqual([])
  })
})
