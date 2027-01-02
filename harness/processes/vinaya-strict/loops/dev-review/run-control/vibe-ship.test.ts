import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { PlanDraft } from '@harness/workflow/tools/plan-draft/draft.js'
import { issueJudgedPartsHash } from '@harness/workflow/tools/plan-review/record.js'
import { checkBareDigits } from '@harness/workflow/tools/body-bare-digits-logic.js'
import { boundaryAccount, checkProjectsRegistered } from '@harness/workflow/tools/task-contract/issue-validation.js'
import { resolveRemoteDefaultBranch } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { checkForgeTitle, COMMIT_TYPES } from '@harness/workflow/tools/task-contract/brief-validation.js'
import { readProjectPaths, validateIssueContent } from '@harness/workflow/tools/task-contract/forge/forge-write.js'
import { projectFieldFromBody } from '@harness/workflow/tools/task-contract/forge/list-tasks.js'
import { readVibeAutoMergeSetting, type VinayaConfig } from '@harness/workflow/integration/config/compose.js'
import { buildInitOps } from '@harness/workflow/integration/artifacts.js'
import { LIVE_VIBE_CHECK, runVibeCheck, type VibeCheckDeps } from '@harness/workflow/integration/vibe-check.js'
import {
  composeVibeBody,
  installShipDependencies,
  liveMarkCommand,
  readRegisteredProjects,
  readReviewCovers,
  readShippedIssue,
  readShortRecord,
  readRequiredChecks,
  requiredChecksMessage,
  requiredChecksStateOf,
  runVibeShip,
  shipRunId,
  VIBE_WORKFLOW,
  type VibeShipDeps,
  vibeDraftName
} from './vibe-ship.js'
import type { MergeStepDeps } from './batch-merge.js'
import type { MergeNoticeSeen } from './merge-wait-notice.js'
import { WITHHELD_PLANNER_TOOLS } from './planner-seat.js'
import { createMemoryTracker, type MemoryTrackerOptions } from '@harness/kernel/adapters/tracker/memory-tracker.js'
import type { MergeCheckRun, MergeCommitStatus } from './batch-merge.js'
import type { RestWorkflowRun } from '../driver/gate-reading.js'
import {
  parseDeferralMarker,
  READY_TESTS_CHECK,
  READY_TESTS_WORKFLOW,
  readDeferredTestsRecord,
  readyCiPlanCommand
} from '@harness/workflow/tools/pre-push-ready-policy.js'
import { programFile } from '@harness/workflow/tools/programs.js'
import { readForgeLogin } from './planner-seat.js'
import { recordVibeWork, trackerIssueStart } from './vibe-record.js'
import { refusingGh } from '@harness/workflow/tests/tracker-only-world.js'

import { SUMMARY_WORD_LIMIT } from '@harness/workflow/tools/task-contract/issue-sections.js'

const FINGERPRINT = 'fp-reviewed'
const ISSUE = 42
/** The short record a Planner writes: a few lines on what changed and why, then its outcome sentences. */
const SHORT_BODY = [
  'Adds the shine feature so the page can glow.',
  'It reads no configuration.',
  '',
  'O1. The page shines once the feature is on.',
  'O2. The glow is off by default.',
  ''
].join('\n')
const REGISTRY = [
  { name: 'vinaya', path: '.' },
  { name: 'cli', path: 'apps/cli' },
  { name: 'portal', path: 'apps/portal' }
]
const BRIEF = [
  '**For:** an interactive coding agent',
  '**Project:** vinaya',
  '**Tier:** 1',
  '- PR title (exact): `Feat(src): The feature`',
  ''
].join('\n')

const tempDirs: string[] = []
const savedEnv: Record<string, string | undefined> = {}
let gitConfigDir = ''
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
beforeAll(() => {
  // Every git call here, the library's included, reads a scratch identity and no machine-wide hook setting.
  // The identity outlives each test's own directories: it goes only after the last test.
  gitConfigDir = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-vibe-ship-gitconfig-')))
  const config = join(gitConfigDir, 'config')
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
  rmSync(gitConfigDir, { recursive: true, force: true })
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
  /** Every planner tool the command called, in order. */
  toolsCalled: string[]
  /** The scan states the next reads answer, in order; `present` once empty. */
  scanQueue: ('absent' | 'present')[]
  scanReads: string[]
  sleeps: number[]
  reviews: string[]
  recorded: Parameters<VibeShipDeps['recordWork']>[0][]
  /** The commit each vibe check judged, and the files its registered checks read there. */
  checkRuns: { commit: string; files: string[] }[]
  /** The published Issues the code host holds, by number. */
  issues: Map<number, { title: string; body: string }>
  /** The pull request the code host holds once `pr create` ran: its state and text; its head is the remote branch. */
  pull: { state: 'open' | 'closed' | 'merged'; body: string } | null
  /** Each `<pr> <head>` a posted review judged. */
  reviewed: Set<string>
}

/**
 * A bare remote on `main`, a main checkout left on another branch with a dirty
 * tracked file, and a linked worktree on the branch to ship, one commit ahead.
 */
function world(opts: { actor?: string; markFails?: boolean; reviewRefusal?: string; brief?: string } = {}): World {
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
  mkdirSync(join(work, 'apps', 'cli'), { recursive: true })
  writeFileSync(join(work, 'apps', 'cli', 'glow.ts'), 'export const glow = false\n')
  writeFileSync(join(work, 'NOTES.md'), 'notes\n')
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
  const toolsCalled: string[] = []
  const scanQueue: ('absent' | 'present')[] = []
  const scanReads: string[] = []
  const sleeps: number[] = []
  const reviews: string[] = []
  const recorded: Parameters<VibeShipDeps['recordWork']>[0][] = []
  const checkRuns: { commit: string; files: string[] }[] = []
  const issues = new Map<number, { title: string; body: string }>()
  const reviewed = new Set<string>()
  const remoteHead = (branch: string): string | null => {
    try {
      return git(remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)
    } catch {
      return null
    }
  }
  // The real vibe check on a throwaway checkout, whose registered checks refuse any tracked file that says CHECK_ERROR.
  const checkDeps: VibeCheckDeps = {
    ...LIVE_VIBE_CHECK,
    checkProgram: () => 'check.ts',
    run: async (_command, _args, cwd) => {
      const files = git(cwd, 'ls-files').split('\n').filter(Boolean)
      checkRuns.push({ commit: git(cwd, 'rev-parse', 'HEAD'), files })
      const bad = files.filter((file) => readFileSync(join(cwd, file), 'utf8').includes('CHECK_ERROR'))
      const checks = [
        {
          name: 'ui-rules',
          status: bad.length > 0 ? 'fail' : 'pass',
          errors: bad.map((file) => ({ severity: 'error', message: `${file} breaks a UI rule` }))
        }
      ]
      return { status: bad.length > 0 ? 1 : 0, stdout: JSON.stringify({ schema: 1, data: { checks } }), stderr: '' }
    }
  }
  const draftOf = (name: string): PlanDraft =>
    ({
      schemaVersion: 1,
      tranche: name,
      revision: 'a'.repeat(40),
      head: git(work, 'rev-parse', 'HEAD'),
      reviewQuestionVersion: 'v1',
      singleIssue: true,
      tasks: [{ number: 1, issue: null, title: 'Feat(src): The feature', body: SHORT_BODY, labels: [] }],
      scope: []
    }) as unknown as PlanDraft

  const deps: VibeShipDeps = {
    cwd: work,
    // A home of its own: no test reads the session records of whoever runs it.
    env: { HOME: root },
    runtimeDir: () => runtime,
    remoteDefault: (cwd) => resolveRemoteDefaultBranch(cwd),
    projects: () => REGISTRY,
    planner: (cwd) => ({
      call: async (tool, args) => {
        const name = String(args.tranche)
        const stored = drafts.get(name)
        if (tool === 'plan_draft_read') {
          return stored
            ? { ok: true, result: { draft: stored.draft, fingerprint: FINGERPRINT } }
            : { ok: false, message: 'none' }
        }
        toolsCalled.push(tool)
        if (tool === 'plan_draft_submit') {
          const draft = args as unknown as PlanDraft
          drafts.set(draft.tranche, { draft, approved: stored?.approved ?? true })
          return { ok: true, result: { fingerprint: FINGERPRINT, tasks: draft.tasks.length } }
        }
        if (tool === 'plan_draft_check') {
          return stored?.approved
            ? { ok: true, result: { fingerprint: FINGERPRINT, warnings: [] } }
            : { ok: false, message: 'task 1: a blocking finding' }
        }
        if (tool === 'plan_approve') {
          calls.push(`approve ${name} ${String(args.fingerprint)}`)
          return { ok: true, result: {} }
        }
        if (tool === 'plan_publish') {
          calls.push(`publish ${name}`)
          if (stored) stored.draft.tasks[0]!.issue = ISSUE
          const task = stored?.draft.tasks[0]
          if (task) issues.set(ISSUE, { title: task.title, body: task.body })
          return {
            ok: true,
            result: { tasks: [{ task: 1, issue: ISSUE, url: null, alreadyPublished: false }], warnings: [] }
          }
        }
        if (tool === 'task_issue_edit') {
          const issue = Number(args.issue)
          const previous = issues.get(issue)
          if (!previous) return { ok: false, message: 'no Issue' }
          const body = String(args.body)
          const names = readProjectPaths(cwd).map((row) => row.name)
          const checked = checkProjectsRegistered(body, [], names)
          if (checked.status !== 'pass') return { ok: false, message: checked.errors.join('\n') }
          issues.set(issue, { ...previous, body })
          return { ok: true, result: {} }
        }
        return { ok: false, message: `unknown tool ${tool}` }
      },
      close: () => {}
    }),
    dispatch: async (role, agent, _prompt, dispatchOpts) => {
      calls.push(`dispatch ${role} ${agent} withheld=${dispatchOpts.plannerSeat?.withheldTools.join(',')}`)
      drafts.set(vibeDraftName('feature/shine'), { draft: draftOf(vibeDraftName('feature/shine')), approved: true })
      return { failureReason: undefined } as never
    },
    plannerSeat: () => ({ command: 'serve', args: ['--seat', 'planner'], withheldTools: WITHHELD_PLANNER_TOOLS }),
    doctrineCommand: () => 'vinaya doctrine --role planner --print',
    readActor: async () => opts.actor ?? 'principal-login',
    principals: () => ['principal-login'],
    install: (checkout) => {
      calls.push('install')
      mkdirSync(join(checkout, 'node_modules'), { recursive: true })
      writeFileSync(join(checkout, 'node_modules', 'marker'), 'installed\n')
      return { status: 0, stdout: '', stderr: '' }
    },
    runProgram: (name, args, cwd) => {
      // `pr create` carries a body file too; only the update's two programs are told apart by theirs.
      const bodyFile = name !== 'pr' && args.includes('--body-file') ? ' --body-file' : ''
      calls.push(`program ${name} ${args[0]}${bodyFile}`)
      programCwds[name] = cwd
      if (name === 'task-brief' && args.includes('--body-file')) {
        // The Issue update program: brings the stored Issue level with the body file and names the added folders.
        const issue = Number(args[1])
        const next = readFileSync(args[args.indexOf('--body-file') + 1] as string, 'utf8')
        const previous = issues.get(issue)
        if (!previous) return { status: 3, stdout: '{"ok":false,"findings":[{"message":"no Issue"}]}\n', stderr: '' }
        if (previous.body === next) {
          return { status: 0, stdout: '{"ok":true,"written":false,"message":"nothing was written"}\n', stderr: '' }
        }
        const inOf = (body: string) => (/^in: (.*)$/m.exec(body)?.[1] ?? '').split(', ')
        const ids = (body: string) => [...body.matchAll(/^(O\d+)\. (.*)$/gm)].map((m) => ({ id: m[1], text: m[2] }))
        const addedFolders = inOf(next).filter((f) => !inOf(previous.body).includes(f))
        const addedOutcomes = ids(next).slice(ids(previous.body).length)
        issues.set(issue, { ...previous, body: next })
        const outcome = {
          ok: true,
          written: true,
          briefUrl: 'https://example.test/issues/42#brief-2',
          recordUrl: 'https://example.test/issues/42#record',
          changes: { addedFolders, addedOutcomes },
          protectedPaths: []
        }
        return { status: 0, stdout: `${JSON.stringify(outcome)}\n`, stderr: '' }
      }
      if (name === 'task-brief') {
        return {
          status: 0,
          stdout: `${opts.brief ?? BRIEF}\nhead=${git(cwd, 'rev-parse', 'HEAD')} detached=${git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')}\n`,
          stderr: ''
        }
      }
      if (name === 'pr-report' && args[0] === '--push') {
        // The push form: the whole body from the file, its Evidence filled for the checkout's commit.
        const sent = readFileSync(args[args.indexOf('--body-file') + 1] as string, 'utf8')
        const evidence = `<!-- VINAYA:EVIDENCE:START -->\nHead: ${git(cwd, 'rev-parse', 'HEAD')}\n<!-- VINAYA:EVIDENCE:END -->`
        programCwds.pushedBranch = git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')
        if (self.pull)
          self.pull.body = sent.replace(/<!-- VINAYA:EVIDENCE:START -->[\s\S]*?<!-- VINAYA:EVIDENCE:END -->/, evidence)
        return { status: 0, stdout: `Pushed the whole body to PR ${args[1]}\n`, stderr: '' }
      }
      if (name === 'pr-report') {
        const file = args[1] as string
        programCwds.body = readFileSync(file, 'utf8')
        return { status: 0, stdout: '', stderr: '' }
      }
      programCwds.created = readFileSync(args[args.indexOf('--body-file') + 1] as string, 'utf8')
      self.pull = { state: 'open', body: programCwds.body ?? '' }
      return { status: 0, stdout: 'https://example.test/pull/7\n', stderr: '' }
    },
    readRepository: () => 'atta-labs/vinaya',
    markSession: (workRef, workflow) => {
      marks.push([workRef, workflow])
      return opts.markFails
        ? { status: 1, stdout: '', stderr: 'no session run is live' }
        : { status: 0, stdout: '', stderr: '' }
    },
    scanState: async (pr, branch, head) => {
      scanReads.push(`${pr} ${branch} ${head}`)
      return scanQueue.shift() ?? 'present'
    },
    mergeReading: () => ({ mergeable: 'MERGEABLE', head: '', base: 'main', defaultBranch: null }),
    sleep: async () => {
      sleeps.push(1)
    },
    review: async (pr, agent) => {
      reviews.push(`${pr} ${agent}`)
      if (opts.reviewRefusal) return { kind: 'refused', message: opts.reviewRefusal }
      reviewed.add(`${pr} ${remoteHead(`task/issue-${ISSUE}`)}`)
      return { kind: 'posted', message: 'Both verdicts posted.' }
    },
    vibeCheck: (cwd) => runVibeCheck({ cwd, committed: true }, checkDeps),
    requiredChecks: async () => ({ state: 'running' }),
    // A fixed start time: the identity a live read would give, without asking `ps`.
    processIdentity: () => ({ pid: process.pid, startTime: 'the test process' }),
    readIssue: async (issue) => issues.get(issue) ?? null,
    pullRequestOf: async (branch) => {
      const head = remoteHead(branch)
      if (self.pull === null || head === null || branch !== `task/issue-${ISSUE}`) return null
      return { number: 7, url: 'https://example.test/pull/7', state: self.pull.state, head, body: self.pull.body }
    },
    reviewCovers: async (pr, _issue, head) => reviewed.has(`${pr} ${head}`),
    // Off, as in a repository without the key; no merge step is ever built.
    autoMergeSetting: () => ({ on: false }),
    mergeStepDeps: () => {
      throw new Error('no merge step while vibeAutoMerge is off')
    },
    // What the Developer's recording was handed; `vibe-record.test.ts` proves what it writes.
    recordWork: async (input) => {
      recorded.push(input)
      return `Recorded round ${recorded.length} on Issue ${input.issue}.`
    },
    out: () => {}
  }
  const self: World = {
    issues,
    pull: null,
    reviewed,
    remote,
    main,
    work,
    runtime,
    calls,
    programCwds,
    marks,
    deps,
    drafts,
    toolsCalled,
    scanQueue,
    scanReads,
    sleeps,
    reviews,
    recorded,
    checkRuns
  }
  return self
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

describe('vibe ship at a usage limit', () => {
  it('stops at once at a usage limit, as on any failed dispatch', async () => {
    const w = world()
    let dispatches = 0
    w.deps.dispatch = async () => {
      dispatches++
      return {
        failureReason: 'usage-limit',
        usageLimit: { agent: 'codex', message: 'limit', resetAtMs: Date.now() + 3_600_000 }
      } as never
    }
    const result = await runVibeShip({ agent: 'codex' }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('The Planner dispatch on codex failed: usage-limit.')
    expect(dispatches).toBe(1)
  })
})

describe('vibe ship over the in-memory tracker with a `gh` that refuses every Issue request', () => {
  it('ships the branch, then answers for the shipped one, and no call is refused', async () => {
    const tracker = createMemoryTracker({ user: 'principal-login', reference: () => String(ISSUE) })
    await tracker.createTask({ title: 'Feat(src): The feature', body: SHORT_BODY, labels: [] })
    let asked = 0
    const recordedWork: string[] = []
    const w = world()
    const source = async () => {
      asked++
      // The Planner's tools in this world write the Issue to its own map: the tracker holds what they wrote.
      const written = w.issues.get(ISSUE)
      if (written) await tracker.updateTask(String(ISSUE), written)
      return tracker
    }
    const guard = refusingGh()
    try {
      const principals = () => ['principal-login']
      const deps: VibeShipDeps = {
        ...w.deps,
        readActor: () => readForgeLogin(source),
        readIssue: (issue) => readShippedIssue(issue, source),
        // The recording step is the real one, its Issue read over the tracker; only its records and Log are stand-ins.
        recordWork: async (input) => {
          const said = await recordVibeWork(input, {
            runtimeDir: () => w.runtime,
            now: Date.now,
            readWork: () => [],
            readIssue: trackerIssueStart(source),
            recorder: () => ({ handle: () => undefined, drain: async () => {}, failed: () => false })
          })
          recordedWork.push(said)
          return said
        },
        reviewCovers: (pr, issue, head) =>
          readReviewCovers(pr, issue, head, { source, pullRequestComments: async () => [], principals })
      }
      await runVibeShip({ agent: 'codex' }, deps)
      const shipped = await runVibeShip({ approve: FINGERPRINT }, deps)
      expect(shipped.kind, shipped.message).toBe('opened')
      expect(recordedWork).toEqual(['The Log records nothing here, so the work is not recorded.'])
      const afterShipping = asked
      await runVibeShip({ agent: 'codex' }, deps)
      expect(asked).toBeGreaterThan(afterShipping)
      expect(guard.refused()).toEqual([])
    } finally {
      guard.restore()
    }
  })
})

describe('vibe ship drafts, stops, then ships on the Principal approval', () => {
  it('stops printing the fingerprint, the preview and the continuing command, then publishes and opens', async () => {
    const w = world()
    const first = await runVibeShip({ agent: 'codex' }, w.deps)
    expect(first.kind, first.message).toBe('stopped')
    expect(first.message).toContain(FINGERPRINT)
    expect(first.message).toContain('Title: Feat(src): The feature')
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
      'install',
      'program pr-report --write',
      'program pr create'
    ])
    // The brief froze from a detached checkout at the remote tip, since removed.
    const tip = git(w.main, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0]
    expect(existsSync(w.programCwds['task-brief'] as string)).toBe(false)
    expect(git(w.remote, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)).toBe(git(w.work, 'rev-parse', 'HEAD'))
    expect(w.programCwds.body).toContain(`Closes #${ISSUE}`)
    expect(w.programCwds.body).toContain('Test Plan: unit-tests-only')
    expect(w.programCwds.body).toContain('<!-- VINAYA:EVIDENCE:START -->')
    // No checkout of the person's moved.
    expect(git(w.main, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('other')
    expect(readFileSync(join(w.main, 'README.md'), 'utf8')).toBe('a change the person has not committed\n')
    expect(git(w.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/shine')
    // The session is marked with the review run's own work reference, `owner/repo#n`.
    expect(w.marks).toEqual([[`atta-labs/vinaya#${ISSUE}`, VIBE_WORKFLOW]])
    expect(tip).toBeDefined()
  })

  it('records the Developer’s work on the Log after publishing and before the review, with its sources', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude', sources: ['specs/planned.md'] }, w.deps)
    expect(w.recorded).toEqual([])
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.message).toContain(`Recorded round 1 on Issue ${ISSUE}.`)
    expect(w.recorded).toHaveLength(1)
    const [work] = w.recorded
    expect(work).toMatchObject({
      issue: ISSUE,
      repository: 'atta-labs/vinaya',
      pullRequest: 7,
      branch: 'feature/shine',
      head: git(w.work, 'rev-parse', 'HEAD'),
      sources: ['specs/planned.md']
    })
    expect(work?.checks?.endMs).toBeGreaterThanOrEqual(work?.checks?.startMs as number)
    expect(work?.dispatched).toHaveLength(1)
  })

  it('leaves out the Planner of a replaced draft too, not only the last one', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    await runVibeShip({ agent: 'claude' }, w.deps)
    await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(w.recorded[0]?.dispatched).toHaveLength(2)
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

  it('marks the session with the bare Issue number when the repository cannot be read', async () => {
    const w = world()
    w.deps.readRepository = () => undefined
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(w.marks).toEqual([[String(ISSUE), VIBE_WORKFLOW]])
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

  it("the Planner's prompt names the branch head as the draft's head", async () => {
    const w = world()
    const prompts: string[] = []
    const dispatch = w.deps.dispatch
    w.deps.dispatch = (role, agent, prompt, opts) => {
      prompts.push(prompt)
      return dispatch(role, agent, prompt, opts)
    }
    await runVibeShip({ agent: 'claude' }, w.deps)
    expect(prompts[0]).toContain(`head \`${git(w.work, 'rev-parse', 'HEAD')}\``)
  })

  it("the Planner's prompt names the doctrine command and no section of it", async () => {
    const w = world()
    const prompts: string[] = []
    const dispatch = w.deps.dispatch
    w.deps.dispatch = (role, agent, prompt, opts) => {
      prompts.push(prompt)
      return dispatch(role, agent, prompt, opts)
    }
    await runVibeShip({ agent: 'claude' }, w.deps)
    expect(prompts[0]).toContain('Run `vinaya doctrine --role planner --print` and read its output first.')
    expect(prompts[0]).not.toContain('section on')
  })

  it('a draft whose head is not the ship record head publishes nothing', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const stored = w.drafts.get(vibeDraftName('feature/shine'))
    if (stored) (stored.draft as { head?: string }).head = 'b'.repeat(40)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('head')
    expect(w.calls.filter((c) => !c.startsWith('dispatch'))).toEqual([])
  })

  it('a draft whose whole-draft check has a blocking finding publishes nothing', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const stored = w.drafts.get(vibeDraftName('feature/shine'))
    if (stored) stored.approved = false
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('whole-draft check')
    expect(w.calls.filter((c) => !c.startsWith('dispatch'))).toEqual([])
  })

  it('--agent stops on a draft with a blocking whole-draft check, writing no ship record', async () => {
    const w = world()
    const dispatch = w.deps.dispatch
    w.deps.dispatch = async (role, agent, prompt, opts) => {
      const handle = await dispatch(role, agent, prompt, opts)
      const stored = w.drafts.get(vibeDraftName('feature/shine'))
      if (stored) stored.approved = false
      return handle
    }
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind).toBe('refused')
    // No ship record: only the list of Planners to leave out of the work.
    expect(readdirSync(join(w.runtime, 'vibe-ship'))).toEqual([`${vibeDraftName('feature/shine')}.planners.json`])
  })

  it('reads no review verdict in either invocation, and the Planner prompt names no plan review tool', async () => {
    const w = world()
    const prompts: string[] = []
    const dispatch = w.deps.dispatch
    w.deps.dispatch = (role, agent, prompt, opts) => {
      prompts.push(prompt)
      return dispatch(role, agent, prompt, opts)
    }
    expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('stopped')
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).kind).toBe('opened')
    expect(w.toolsCalled.filter((t) => t.startsWith('plan_review'))).toEqual([])
    expect(prompts[0]).not.toContain('plan_review')
    expect(prompts[0]).not.toContain('plan review')
  })

  it('the approving run ships the recorded head with uncommitted tracked changes left in place', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    writeFileSync(join(w.work, 'src', 'feature.ts'), 'a later edit the person has not committed\n')
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(readFileSync(join(w.work, 'src', 'feature.ts'), 'utf8')).toBe('a later edit the person has not committed\n')
    expect(git(w.remote, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)).toBe(git(w.work, 'rev-parse', 'HEAD'))
  })

  it('a local task branch the command did not create is refused and left in place', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    git(w.main, 'branch', `task/issue-${ISSUE}`, 'main')
    const before = git(w.main, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(`task/issue-${ISSUE}`)
    expect(git(w.main, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)).toBe(before)
    expect(w.calls.some((c) => c.startsWith('program pr'))).toBe(false)
  })

  it('a failure after publishing resumes from the failed step on the next approving run', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const runProgram = w.deps.runProgram
    let failReport = true
    w.deps.runProgram = (name, args, cwd) => {
      if (name === 'pr-report' && failReport) {
        failReport = false
        w.calls.push(`program ${name} ${args[0]}`)
        return { status: 1, stdout: '', stderr: 'the checks could not run' }
      }
      return runProgram(name, args, cwd)
    }
    const failed = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(failed.kind).toBe('refused')
    expect(failed.message).toContain(`Issue #${ISSUE} is published`)
    expect(failed.message).toContain(`vinaya vibe ship --approve ${FINGERPRINT}`)
    expect(git(w.work, 'branch', '--list', `task/issue-${ISSUE}`)).toBe('')

    const resumed = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(resumed.kind, resumed.message).toBe('opened')
    const draft = vibeDraftName('feature/shine')
    expect(w.calls.slice(1)).toEqual([
      `approve ${draft} ${FINGERPRINT}`,
      `publish ${draft}`,
      'program task-brief --issue',
      'install',
      'program pr-report --write',
      'install',
      'program pr-report --write',
      'program pr create'
    ])
  })

  for (const agent of ['claude', 'codex'] as const) {
    it(`composes the light draft from the diff on ${agent}, and the Issue gate's light subset passes it`, async () => {
      const w = world()
      const prompts: string[] = []
      const dispatch = w.deps.dispatch
      w.deps.dispatch = (role, vendor, prompt, opts) => {
        prompts.push(prompt)
        return dispatch(role, vendor, prompt, opts)
      }
      const result = await runVibeShip({ agent }, w.deps)
      expect(result.kind, result.message).toBe('stopped')
      expect(w.calls).toEqual([`dispatch planner ${agent} withheld=plan_approve,plan_publish`])
      expect(w.toolsCalled).toEqual(['plan_draft_submit', 'plan_draft_check'])
      // The Planner is asked for the short record only.
      expect(prompts[0]).toContain('Write no Project, Surface, Boundary, Test plan')
      expect(prompts[0]).not.toContain('Run `plan_draft_check`')

      const stored = w.drafts.get(vibeDraftName('feature/shine'))?.draft
      expect(stored?.singleIssue).toBe(true)
      expect(stored?.head).toBe(git(w.work, 'rev-parse', 'HEAD'))
      expect(stored?.tasks).toHaveLength(1)
      const task = stored?.tasks[0]
      expect(task?.title).toBe('Feat(src): The feature')
      expect(task?.labels).toEqual(['vinaya/vibe'])
      const body = task?.body ?? ''
      // The Project line: the registered project of each changed path, the root project only for the root file.
      expect(body).toContain('**Project:** cli, vinaya')
      expect(body).toContain('in: *, apps/cli, src')
      expect(body).toContain('Pinned files: `NOTES.md`, `apps/cli/glow.ts`, `src/feature.ts`.')
      expect(body).toContain('O1. The page shines once the feature is on.')
      expect(body).toContain('O2. The glow is off by default.')
      expect(body).toContain('Adds the shine feature so the page can glow. It reads no configuration.')

      const changed = ['NOTES.md', 'apps/cli/glow.ts', 'src/feature.ts']
      const errors = validateIssueContent({
        body,
        labels: ['vinaya/vibe'],
        light: true,
        sharedPackages: [],
        projectPaths: REGISTRY,
        retryCommand: 'retry',
        issueNumber: null,
        briefSectionsSinceIssue: null,
        resolvesToFile: () => true,
        readFile: () => null,
        docOwnersContent: null,
        subjectRef: '',
        collisionPeers: null,
        subjectFiles: changed,
        collisionThreshold: 1,
        commandReference: { file: null, binary: 'vinaya', commands: [], text: '' },
        configReference: { files: [], keys: [], text: '' },
        pinnedFileImporters: [],
        existsInTree: () => false,
        trackedFiles: changed
      }).filter((e) => e.severity !== 'warning')
      expect(errors).toEqual([])
    })
  }

  for (const agent of ['claude', 'codex'] as const) {
    it(`on ${agent}, a commit whose checks fail stops the ship with every finding before any Planner starts`, async () => {
      const w = world()
      writeFileSync(join(w.work, 'src', 'broken.ts'), 'CHECK_ERROR\n')
      writeFileSync(join(w.work, 'apps', 'cli', 'broken.ts'), 'CHECK_ERROR\n')
      git(w.work, 'add', '.')
      git(w.work, 'commit', '-m', 'broken')
      const result = await runVibeShip({ agent }, w.deps)
      expect(result.kind).toBe('refused')
      expect(result.message).toContain('no Planner started')
      expect(result.message).toContain('ui-rules: apps/cli/broken.ts breaks a UI rule')
      expect(result.message).toContain('ui-rules: src/broken.ts breaks a UI rule')
      expect(result.message).toContain('No test ran: the tests run in CI.')
      expect(w.calls).toEqual([])
      expect(w.toolsCalled).toEqual([])
      expect(existsSync(w.runtime)).toBe(false)
    })

    it(`on ${agent}, an uncommitted trial file beside the commit changes nothing in the answer`, async () => {
      const w = world()
      writeFileSync(join(w.work, 'src', 'trial.ts'), 'CHECK_ERROR\n')
      const head = git(w.work, 'rev-parse', 'HEAD')
      const result = await runVibeShip({ agent }, w.deps)
      expect(result.kind, result.message).toBe('stopped')
      expect(w.calls).toEqual([`dispatch planner ${agent} withheld=plan_approve,plan_publish`])
      expect(w.checkRuns).toHaveLength(1)
      expect(w.checkRuns[0]?.commit).toBe(head)
      expect(w.checkRuns[0]?.files).not.toContain('src/trial.ts')
      expect(existsSync(join(w.work, 'src', 'trial.ts'))).toBe(true)
    })
  }

  /** The stand-in Planner stores this title in place of its own. */
  function plannerWrites(w: World, title: string): void {
    const dispatch = w.deps.dispatch
    w.deps.dispatch = async (role, agent, prompt, opts) => {
      const handle = await dispatch(role, agent, prompt, opts)
      const stored = w.drafts.get(vibeDraftName('feature/shine'))
      if (stored) stored.draft.tasks[0]!.title = title
      return handle
    }
  }

  it("puts a lower-case title into Vinaya's form, on the stored draft, the shown text and the published Issue", async () => {
    const w = world()
    plannerWrites(w, 'chore(src): Upgrade the client')
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('stopped')
    expect(result.message).toContain('Title: Chore(src): Upgrade the client')
    expect(w.drafts.get(vibeDraftName('feature/shine'))?.draft.tasks[0]?.title).toBe('Chore(src): Upgrade the client')
    const approved = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(approved.kind, approved.message).toBe('opened')
    expect(w.issues.get(ISSUE)?.title).toBe('Chore(src): Upgrade the client')
  })

  it("keeps a title that already has Vinaya's form letter for letter", async () => {
    const w = world()
    plannerWrites(w, 'Fix(src): keep the small letter')
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('stopped')
    expect(w.drafts.get(vibeDraftName('feature/shine'))?.draft.tasks[0]?.title).toBe('Fix(src): keep the small letter')
  })

  it('leaves a title of an unknown type for the whole-draft check to refuse', async () => {
    const w = world()
    plannerWrites(w, 'upgrade(src): The client')
    // This stand-in check judges the stored title with the real rule.
    const planner = w.deps.planner
    w.deps.planner = (cwd) => {
      const seat = planner(cwd)
      return {
        ...seat,
        call: async (tool, args) => {
          if (tool !== 'plan_draft_check') return seat.call(tool, args)
          const title = w.drafts.get(String(args.tranche))?.draft.tasks[0]?.title ?? ''
          const judged = checkForgeTitle(title)
          return judged.status === 'pass' ? seat.call(tool, args) : { ok: false, message: judged.errors.join('\n') }
        }
      }
    }
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(checkForgeTitle('upgrade(src): The client').errors[0] as string)
  })

  it("tells the Planner the allowed types and that the title keeps Vinaya's form", async () => {
    const w = world()
    const prompts: string[] = []
    const dispatch = w.deps.dispatch
    w.deps.dispatch = (role, vendor, prompt, opts) => {
      prompts.push(prompt)
      return dispatch(role, vendor, prompt, opts)
    }
    await runVibeShip({ agent: 'claude' }, w.deps)
    const line = prompts[0]?.split('\n').find((l) => l.startsWith("- The task's title is ")) ?? ''
    for (const type of COMMIT_TYPES) expect(line).toContain(type)
    expect(line).toContain("even when the project's commit messages have another one")
  })

  it('refuses a short record that is incomplete, storing no composed draft', async () => {
    const w = world()
    const dispatch = w.deps.dispatch
    w.deps.dispatch = async (role, agent, prompt, opts) => {
      const handle = await dispatch(role, agent, prompt, opts)
      const stored = w.drafts.get(vibeDraftName('feature/shine'))
      if (stored) stored.draft.tasks[0]!.body = 'Only a summary, no outcome sentences.'
      return handle
    }
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('outcome sentences')
    expect(w.toolsCalled).toEqual([])
    // No ship record: only the list of Planners to leave out of the work.
    expect(readdirSync(join(w.runtime, 'vibe-ship'))).toEqual([`${vibeDraftName('feature/shine')}.planners.json`])
  })

  it('starts no Planner on a branch whose draft already records a published Issue, and drafts no second one', async () => {
    const w = world()
    expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('stopped')
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).kind).toBe('opened')
    const dispatched = w.calls.filter((c) => c.startsWith('dispatch')).length
    const again = await runVibeShip({ agent: 'codex' }, w.deps)
    expect(again.kind, again.message).toBe('updated')
    expect(w.calls.filter((c) => c.startsWith('dispatch'))).toHaveLength(dispatched)
    expect(w.calls.filter((c) => c.startsWith('publish') || c === 'program pr create')).toHaveLength(2)
  })

  it('refuses on a ship record that names the published Issue, and leaves that record in place', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const failing = w.deps.runProgram
    w.deps.runProgram = (name, args, cwd) =>
      name === 'pr-report' ? { status: 1, stdout: '', stderr: 'no report' } : failing(name, args, cwd)
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).kind).toBe('refused')
    const recordFile = join(w.runtime, 'vibe-ship', `${vibeDraftName('feature/shine')}.json`)
    const before = readFileSync(recordFile, 'utf8')
    // The stored draft forgets its Issue: the ship record alone names it.
    const stored = w.drafts.get(vibeDraftName('feature/shine'))
    if (stored) stored.draft.tasks[0]!.issue = null
    const again = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(again.kind).toBe('refused')
    expect(again.message).toContain(`Issue #${ISSUE}`)
    expect(readFileSync(recordFile, 'utf8')).toBe(before)
    expect(w.calls.filter((c) => c.startsWith('dispatch'))).toHaveLength(1)
  })

  it('opens a pull request whose body passes the body checks', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).kind).toBe('opened')
    const body = w.programCwds.body as string
    expect(checkBareDigits(body).violations).toEqual([])
    expect(body).toContain(`Closes #${ISSUE}`)
    expect(body).toContain('Test Plan: unit-tests-only')
    expect(projectFieldFromBody(body).names).toEqual(['cli', 'vinaya'])
    expect(body).toContain('**Tier:** 1')
  })

  for (const marker of ['VINAYA_ROLE', 'VINAYA_DRIVER_PID']) {
    it(`the approving run refuses inside a dispatched agent session (${marker} set)`, async () => {
      const w = world()
      await runVibeShip({ agent: 'claude' }, w.deps)
      const result = await runVibeShip({ approve: FINGERPRINT }, { ...w.deps, env: { [marker]: 'planner' } })
      expect(result.kind).toBe('refused')
      expect(result.message).toContain(marker)
      expect(w.calls.filter((c) => !c.startsWith('dispatch'))).toEqual([])
    })
  }
})

describe('vibe ship --approve ends with a reviewed pull request', () => {
  it('waits through an absent then pending scan, then reviews with the drafted agent', async () => {
    const w = world()
    await runVibeShip({ agent: 'codex' }, w.deps)
    w.scanQueue.push('absent', 'absent', 'present')
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(w.scanReads).toHaveLength(3)
    expect(w.scanReads[0]).toBe(`7 task/issue-${ISSUE} ${git(w.work, 'rev-parse', 'HEAD')}`)
    expect(w.sleeps).toHaveLength(2)
    expect(w.reviews).toEqual(['7 codex'])
    expect(result.message).toContain('Both verdicts posted.')
    expect(existsSync(join(w.runtime, 'vibe-ship', `${vibeDraftName('feature/shine')}.json`))).toBe(false)
  })

  it('a scan still absent at the bound runs no review and prints the command that resumes it', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    w.deps.scanState = async () => 'absent'
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('opened')
    expect(w.reviews).toEqual([])
    expect(result.message).toContain('vinaya vibe review 7 --agent claude')
  })

  it('a refused review prints its reason and the resume command, keeping the agent for a retry', async () => {
    const w = world({ reviewRefusal: 'The secret scan failed.' })
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('opened')
    expect(result.message).toContain('The secret scan failed.')
    expect(result.message).toContain('vinaya vibe review 7 --agent claude')
    const again = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(again.kind, again.message).toBe('opened')
    expect(w.reviews).toEqual(['7 claude', '7 claude'])
    expect(w.marks).toHaveLength(1)
  })

  it('a scan read that throws runs no review and prints the resume command', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    w.deps.scanState = async () => {
      throw new Error('forge unreachable')
    }
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(w.reviews).toEqual([])
    expect(result.message).toContain('forge unreachable')
    expect(result.message).toContain('vinaya vibe review 7 --agent claude')
  })

  it('a failed Log mark is retried on the next resume, not reported as done', async () => {
    const w = world({ markFails: true, reviewRefusal: 'not yet' })
    await runVibeShip({ agent: 'claude' }, w.deps)
    await runVibeShip({ approve: FINGERPRINT }, w.deps)
    const again = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(w.marks).toHaveLength(2)
    expect(again.message).not.toContain('already marked')
  })

  it('a ship record with no agent skips the review and prints the review command', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const file = join(w.runtime, 'vibe-ship', `${vibeDraftName('feature/shine')}.json`)
    const record = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    delete record.agent
    writeFileSync(file, JSON.stringify(record))
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(w.reviews).toEqual([])
    expect(w.scanReads).toEqual([])
    expect(result.message).toContain('vinaya vibe review 7 --agent <claude|codex>')
  })
})

describe('vibe ship --approve pushes and fills evidence where dependencies resolve', () => {
  it('installs the dependencies in its own worktree, never linking the checkout node_modules', async () => {
    const w = world()
    mkdirSync(join(w.work, 'node_modules'))
    writeFileSync(join(w.work, 'node_modules', 'checkout-only'), 'linked\n')
    const hooks = join(git(w.main, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(
      join(hooks, 'pre-push'),
      '#!/bin/sh\ntest -e node_modules/marker || { echo "no node_modules" >&2; exit 1; }\n',
      { mode: 0o755 }
    )
    const seen: boolean[] = []
    const runProgram = w.deps.runProgram
    w.deps.runProgram = (name, args, cwd) => {
      if (name === 'pr-report') {
        seen.push(existsSync(join(cwd, 'node_modules', 'marker')))
        seen.push(existsSync(join(cwd, 'node_modules', 'checkout-only')))
      }
      return runProgram(name, args, cwd)
    }
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(seen).toEqual([true, false])
    expect(git(w.remote, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)).toBe(git(w.work, 'rev-parse', 'HEAD'))
  })
})

describe('vibe ship --approve leaves its tests to required CI through a ship marker', () => {
  /**
   * A pre-push hook that copies the marker it finds to `seen`, and — standing in for an opted-in default branch —
   * writes the deferred-tests record the real hook writes for the pushed commit, then exits with `exit`.
   */
  function shipHook(w: World, opts: { defer: boolean; exit: number }): string {
    const seen = join(dirname(w.remote), 'seen-marker')
    const hooks = join(git(w.main, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks')
    mkdirSync(hooks, { recursive: true })
    const record = [
      'record="$(git rev-parse --git-path vinaya/ready-tests-deferred.json)"',
      'mkdir -p "$(dirname "$record")"',
      `printf '{"version":1,"kind":"ship","head":"%s","branch":"task/issue-${ISSUE}","runId":"${shipRunId(ISSUE)}","workflow":"${READY_TESTS_WORKFLOW}","check":"${READY_TESTS_CHECK}","recordedAt":"now"}\\n' "$lsha" > "$record"`
    ]
    writeFileSync(
      join(hooks, 'pre-push'),
      [
        '#!/bin/sh',
        'read lref lsha rref rsha',
        'marker="$(git rev-parse --git-path vinaya/ready-deferral)"',
        `if [ -f "$marker" ]; then cp "$marker" "${seen}"; fi`,
        ...(opts.defer ? record : []),
        `exit ${opts.exit}`,
        ''
      ].join('\n'),
      { mode: 0o755 }
    )
    return seen
  }

  /** Whether the marker is still under the throwaway worktree's git directory when the report program runs. */
  function markerAtReport(w: World): boolean[] {
    const left: boolean[] = []
    const runProgram = w.deps.runProgram
    w.deps.runProgram = (name, args, cwd) => {
      if (name === 'pr-report')
        left.push(existsSync(git(cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'vinaya/ready-deferral')))
      return runProgram(name, args, cwd)
    }
    return left
  }

  for (const agent of ['claude', 'codex'] as const) {
    it(`on ${agent}, the marker names this process, the branch and the commit during the push, and is gone after it`, async () => {
      const w = world()
      const seen = shipHook(w, { defer: true, exit: 0 })
      const left = markerAtReport(w)
      await runVibeShip({ agent }, w.deps)
      const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
      expect(result.kind, result.message).toBe('opened')
      const head = git(w.work, 'rev-parse', 'HEAD')
      const marker = parseDeferralMarker(readFileSync(seen, 'utf8'))
      expect(marker).toMatchObject({ kind: 'ship', branch: `task/issue-${ISSUE}`, head, runId: shipRunId(ISSUE) })
      expect(marker?.driver.pid).toBe(process.pid)
      expect(Date.parse(marker?.expiresAt ?? '')).toBeGreaterThan(Date.now())
      expect(left).toEqual([false])
      // The body names the pending required check, from the record the hook left.
      const body = w.programCwds.body as string
      const line = readyCiPlanCommand({ workflow: READY_TESTS_WORKFLOW, check: READY_TESTS_CHECK })
      expect(body).toContain(['```', line, '```'].join('\n'))
      expect(body).not.toContain('Test Plan: unit-tests-only')
    })

    it(`on ${agent}, a failed push removes the marker too`, async () => {
      const w = world()
      const seen = shipHook(w, { defer: false, exit: 1 })
      await runVibeShip({ agent }, w.deps)
      // The checkout the push ran in goes with the refusal: read its git directory while the hook still sees it.
      const gitDirs: string[] = []
      const install = w.deps.install
      w.deps.install = (checkout) => {
        gitDirs.push(git(checkout, 'rev-parse', '--path-format=absolute', '--git-path', 'vinaya/ready-deferral'))
        return install(checkout)
      }
      const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
      expect(result.kind).toBe('refused')
      expect(result.message).toContain('pushing')
      expect(parseDeferralMarker(readFileSync(seen, 'utf8'))).toMatchObject({ kind: 'ship' })
      expect(gitDirs).toHaveLength(1)
      expect(existsSync(gitDirs[0] as string)).toBe(false)
    })
  }

  it('a push the hook left no record for keeps the old sentinel, and never names a check', async () => {
    const w = world()
    shipHook(w, { defer: false, exit: 0 })
    await runVibeShip({ agent: 'claude' }, w.deps)
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).kind).toBe('opened')
    const body = w.programCwds.body as string
    expect(body).toContain('Test Plan: unit-tests-only')
    expect(body).not.toContain('required-ci')
  })
})

describe('vibe ship --approve ends saying how the required checks stand', () => {
  const NOT_READY = 'The pull request is not ready to merge while its required checks are not green.'
  it.each([
    ['green', { state: 'green' as const }, 'green. Every required check passed.', false],
    ['red', { state: 'red' as const, failed: ['Vinaya CI'] }, 'red (Vinaya CI failed).', true],
    ['still running', { state: 'running' as const }, 'still running.', true]
  ])('%s prints its sentence on the last line', async (_name, state, sentence, notReady) => {
    const w = world()
    const reads: string[] = []
    w.deps.requiredChecks = async (pr, head) => {
      reads.push(`${pr} ${head}`)
      return state
    }
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    const head = git(w.work, 'rev-parse', 'HEAD')
    expect(reads).toEqual([`7 ${head}`])
    const last = result.message.split('\n').at(-1) as string
    expect(last).toContain(`Required checks on ${head}: ${sentence}`)
    expect(last.includes(NOT_READY)).toBe(notReady)
  })

  it('a read that throws is printed as unreadable, and the pull request is not ready', async () => {
    const w = world()
    w.deps.requiredChecks = async () => {
      throw new Error('forge unreachable')
    }
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(result.message).toContain('could not be read (forge unreachable)')
    expect(result.message).toContain(NOT_READY)
  })

  it('reads the rollup: a failed required check is red, an unfinished or missing one runs, others are ignored', () => {
    const HEAD = 'c'.repeat(40)
    const run = (name: string, status: string, conclusion: string | null, required = true, startedAt = '1') => ({
      name,
      required,
      status,
      conclusion,
      stepCount: 1,
      checkSuiteId: null,
      startedAt
    })
    const of = (
      runs: ReturnType<typeof run>[],
      statuses: { context: string; required: boolean; state: string }[] = []
    ) => requiredChecksStateOf({ head: HEAD, runs, statuses }, HEAD)
    expect(of([run('Vinaya CI', 'COMPLETED', 'SUCCESS'), run('lint', 'COMPLETED', 'FAILURE', false)])).toEqual({
      state: 'green'
    })
    expect(of([run('Vinaya CI', 'COMPLETED', 'FAILURE')])).toEqual({ state: 'red', failed: ['Vinaya CI'] })
    expect(of([run('Vinaya CI', 'IN_PROGRESS', null)])).toEqual({ state: 'running' })
    expect(of([])).toEqual({ state: 'unreported', noneRequired: true })
    expect(of([], [{ context: 'ci', required: true, state: 'PENDING' }])).toEqual({ state: 'running' })
    expect(of([], [{ context: 'ci', required: true, state: 'ERROR' }])).toEqual({ state: 'red', failed: ['ci'] })
    // A rerun decides over the run it replaced.
    expect(
      of([run('Vinaya CI', 'COMPLETED', 'FAILURE', true, '1'), run('Vinaya CI', 'IN_PROGRESS', null, true, '2')])
    ).toEqual({ state: 'running' })
    expect(requiredChecksStateOf(null, HEAD).state).toBe('unreadable')
    expect(requiredChecksStateOf({ head: 'd'.repeat(40), runs: [], statuses: [] }, HEAD).state).toBe('unreadable')
  })
})

describe('closing lines when the base branch requires a check by name', () => {
  const head = 'c'.repeat(40)
  const check = (name: string, required: boolean, conclusion = 'SUCCESS'): MergeCheckRun => ({
    name,
    required,
    status: 'COMPLETED',
    conclusion,
    stepCount: 1,
    checkSuiteId: 1,
    startedAt: '2026-01-01T00:00:00Z'
  })
  const line = async (
    runs: MergeCheckRun[],
    names: string[],
    statuses: MergeCommitStatus[] = [],
    asked: (string | undefined)[] = []
  ) =>
    requiredChecksMessage(
      head,
      await readRequiredChecks({ owner: 'acme', repo: 'widgets' }, 7, head, {
        requiredCheck: () => null,
        checks: () => ({ head, baseRef: 'release', runs, statuses }),
        workflowRuns: () => [],
        advisoryWorkflows: () => [],
        branchChecks: (base) => {
          asked.push(base)
          return { names }
        }
      })
    )
  const notReady = 'The pull request is not ready to merge while its required checks are not green.'

  it('names the absent one of two required, with the other passed', async () => {
    const asked: (string | undefined)[] = []
    const message = await line([check('unit', true)], ['unit', 'e2e'], [], asked)
    expect(message).toBe(
      `Required checks on ${head}: Waiting on e2e, which the base branch requires and which has not reported. ${notReady}`
    )
    expect(asked).toEqual(['release'])
  })

  it('names every required one when all are absent and other checks passed', async () => {
    const message = await line([check('lint', false)], ['unit', 'e2e'])
    expect(message).toContain('Waiting on unit, e2e, which the base branch requires and which have not reported.')
    expect(message).toContain(notReady)
    expect(message).not.toContain(': green')
  })

  it('is red beside a failed check, and still names the absent one', async () => {
    const message = await line([check('unit', true, 'FAILURE')], ['unit', 'e2e'])
    expect(message).toStartWith(`Required checks on ${head}: red (unit failed). Waiting on e2e,`)
    expect(message).toContain(notReady)
  })

  it('counts a commit status of that name as reported', async () => {
    const message = await line(
      [check('unit', true)],
      ['unit', 'ci/external'],
      [{ context: 'ci/external', required: true, state: 'SUCCESS' }]
    )
    expect(message).toBe(`Required checks on ${head}: green. Every required check passed.`)
  })

  async function withGh(script: string): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'vibe-ship-rules-'))
    const savedPath = process.env.PATH
    try {
      writeFileSync(join(dir, 'gh'), `#!/bin/sh\ncase "$4" in\n${script}\n*) exit 1 ;;\nesac\n`, { mode: 0o755 })
      process.env.PATH = `${dir}:${savedPath}`
      return requiredChecksMessage(
        head,
        await readRequiredChecks({ owner: 'acme', repo: 'widgets' }, 7, head, {
          requiredCheck: () => null,
          checks: () => ({ head, baseRef: 'main', runs: [check('unit', true)], statuses: [] })
        })
      )
    } finally {
      process.env.PATH = savedPath
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const rules = 'repos/acme/widgets/rules/branches/main*'
  const branch = 'repos/acme/widgets/branches/main'
  const open = `echo '{"protected":false}'`
  const refuse = 'echo "gh: Resource not accessible (HTTP 403)" >&2; exit 1'
  const planRequired =
    'echo "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)" >&2; exit 1'

  it.each([
    ['rules', `${rules}) ${refuse} ;;\n${branch}) ${open} ;;`],
    ['branch', `${rules}) : ;;\n${branch}) ${refuse} ;;`]
  ])('a refused %s read says it could not tell, never green', async (_read, script) => {
    const message = await withGh(script)
    expect(message).toContain('Could not tell whether every required check reported')
    expect(message).toContain('gh: Resource not accessible (HTTP 403)')
    expect(message).toContain(notReady)
    expect(message).not.toContain(': green')
  })

  it.each([
    ['nothing required', `${rules}) : ;;\n${branch}) ${open} ;;`],
    ['a plan that cannot require checks', `${rules}) ${planRequired} ;;\n${branch}) ${open} ;;`]
  ])('with %s it answers as before', async (_name, script) => {
    expect(await withGh(script)).toBe(`Required checks on ${head}: green. Every required check passed.`)
  })
})

describe('vibe ship --approve refuses when the worktree install fails', () => {
  it('names the install and pushes nothing', async () => {
    const w = world()
    w.deps.install = () => ({ status: 1, stdout: '', stderr: 'lockfile had changes, but lockfile is frozen' })
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('installing its dependencies failed')
    expect(result.message).toContain('lockfile is frozen')
    expect(() => git(w.remote, 'rev-parse', '--verify', `refs/heads/task/issue-${ISSUE}`)).toThrow()
  })
})

describe('the Log mark command', () => {
  it("runs the repository's own log-sdk program with bun, never a bare vinaya-log", () => {
    const mark = liveMarkCommand('42', 'vibe')
    expect(mark.command).toBe('bun')
    expect(mark.args[0]).toMatch(/log-sdk\/(src|dist)\/bin\/vinaya-log\.(ts|js)$/)
    expect(existsSync(mark.args[0] as string)).toBe(true)
    expect(mark.args.slice(1)).toEqual(['mark', '--work', '42', '--workflow', 'vibe'])
  })
})

describe('vibe ship --approve on a branch that moved forward', () => {
  function commitOn(w: World, file: string): string {
    writeFileSync(join(w.work, file), `${file}\n`)
    git(w.work, 'add', file)
    git(w.work, 'commit', '-m', file)
    return git(w.work, 'rev-parse', 'HEAD')
  }
  /** Makes the named program fail while `state.on` holds, passing every other call through. */
  function failing(w: World, name: string): { on: boolean } {
    const state = { on: true }
    const runProgram = w.deps.runProgram
    w.deps.runProgram = (program, args, cwd) =>
      program === name && state.on
        ? { status: 1, stdout: '', stderr: `${name} failed` }
        : runProgram(program, args, cwd)
    return state
  }

  it('an unpublished draft is refused with its redraft command', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    commitOn(w, 'src/more.ts')
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('draft it again')
    expect(w.calls.filter((c) => !c.startsWith('dispatch'))).toEqual([])
  })

  it('a published Issue on a branch moved forward ships the current head, publishing nothing twice', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const brief = failing(w, 'task-brief')
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).kind).toBe('refused')
    brief.on = false
    const moved = commitOn(w, 'src/more.ts')
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(git(w.remote, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)).toBe(moved)
    expect(w.calls.filter((c) => c === `publish ${vibeDraftName('feature/shine')}`)).toHaveLength(1)
    expect(w.pull?.body).toContain(
      'The Issue was drafted from the original finished diff, checked as a whole and approved. This pull request includes later commits, and the Issue was brought up to date before it opened.'
    )
  })

  it('a second resume after a failed later step ships the newer descendant of the pushed head', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const brief = failing(w, 'task-brief')
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).kind).toBe('refused')
    brief.on = false
    const report = failing(w, 'pr-report')
    commitOn(w, 'src/more.ts')
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).kind).toBe('refused')
    const newest = commitOn(w, 'src/even-more.ts')
    git(w.remote, 'update-ref', '-d', `refs/heads/task/issue-${ISSUE}`)
    report.on = false
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(git(w.remote, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)).toBe(newest)
  })

  it('a head that does not descend from the drafted one is refused', async () => {
    const w = world()
    await runVibeShip({ agent: 'claude' }, w.deps)
    const brief = failing(w, 'task-brief')
    await runVibeShip({ approve: FINGERPRINT }, w.deps)
    brief.on = false
    git(w.work, 'reset', '--hard', 'main')
    commitOn(w, 'OTHER.md')
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('no longer descends')
  })
})

describe('vibe ship composes one Boundary even when the Planner wrote its own sections', () => {
  it('keeps the account and drops the Planner Project, headings, Surface lines, pins and Out clause', () => {
    const record = readShortRecord({
      title: 'Fix(planner): A Boundary pins a path',
      labels: ['vinaya/vibe'],
      body: [
        '**Project:** vinaya',
        '',
        '## Objectives',
        '',
        'O1. A Boundary pins the path.',
        '',
        '## Surface',
        '',
        'in: src/lib',
        'out: —',
        '',
        '**Boundary** — The reader dropped the path. Pinned files: `src/lib/a.ts`. Out: `src/other`.'
      ].join('\n')
    })
    expect(record.summary).toBe('The reader dropped the path.')
    expect(record.objectives).toEqual(['A Boundary pins the path.'])
    const body = composeVibeBody({ record, registry: [{ name: 'app', path: '.' }], changed: ['src/lib/a.ts'] })
    expect(body.match(/\*\*Boundary\*\*/g)).toHaveLength(1)
    expect(body).toContain('**Boundary** — The reader dropped the path. Pinned files: `src/lib/a.ts`.')
    expect(body).not.toContain('Out:')
  })
})

describe('vibe ship pins only the files the diff changes', () => {
  it('covers a route folder written in brackets by a folder above that holds a plain file', () => {
    const record = readShortRecord({
      title: 'Feat(portal): A task has its page',
      labels: ['vinaya/vibe'],
      body: ['A task has a page of its own.', '', 'O1. A task has its page.'].join('\n')
    })
    const body = composeVibeBody({
      record,
      registry: [{ name: 'app', path: '.' }],
      changed: ['app/live/page.tsx', 'app/live/task/[task]/page.tsx', 'app/(site)/page.tsx']
    })
    expect(body).toContain('in: app/(site), app/live\n')
  })

  it('leaves a path the Planner backticks in its account as plain text', () => {
    const record = readShortRecord({
      title: 'Fix(planner): A Boundary pins a route-group path',
      labels: ['vinaya/vibe'],
      body: [
        'A path like `app/(site)/_components/Glow.tsx` was dropped; `parse()` stays code.',
        '',
        'O1. A Boundary pins the path.'
      ].join('\n')
    })
    const body = composeVibeBody({ record, registry: [{ name: 'app', path: '.' }], changed: ['src/lib/a.ts'] })
    expect(body).toContain('A path like app/(site)/_components/Glow.tsx was dropped; `parse()` stays code.')
    expect(body).toContain('Pinned files: `src/lib/a.ts`.')
  })
})

describe('the body vibe ship composes passes the real whole-draft check', () => {
  it('gives no blocking finding for a light record of a two-file diff, and drops a Data sources line', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vinaya-vibe-check-'))
    const bin = mkdtempSync(join(tmpdir(), 'vinaya-vibe-check-gh-'))
    const before = process.cwd()
    const saved = { repo: process.env.VINAYA_REPO, github: process.env.GITHUB_REPOSITORY, path: process.env.PATH }
    const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    try {
      const remote = join(root, 'remote')
      const local = join(root, 'local')
      mkdirSync(join(remote, 'src', 'lib'), { recursive: true })
      git(root, ['init', '-q', '-b', 'main', remote])
      git(remote, ['config', 'user.email', 'a@example.com'])
      git(remote, ['config', 'user.name', 'A'])
      writeFileSync(join(remote, 'src', 'lib', 'a.ts'), 'export const a = 1\n')
      writeFileSync(join(remote, 'src', 'lib', 'b.ts'), 'export const b = 1\n')
      git(remote, ['add', '.'])
      git(remote, ['commit', '-q', '-m', 'seed'])
      git(root, ['clone', '-q', remote, local])
      const revision = git(local, ['rev-parse', 'HEAD'])
      const config = Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64')
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/sh\nif [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${config}'; exit 0; fi\nexit 1\n`
      )
      execFileSync('chmod', ['+x', join(bin, 'gh')])
      process.env.PATH = `${bin}:${saved.path ?? ''}`
      process.env.VINAYA_REPO = 'test-owner/test-repo'
      process.env.GITHUB_REPOSITORY = 'test-owner/test-repo'
      process.chdir(local)

      const record = readShortRecord({
        title: 'Fix(lib): A reader keeps the path',
        labels: ['vinaya/vibe'],
        body: [
          '**Project:** app',
          '',
          'The reader dropped the path.',
          '**Data sources** — O1: reads `src/lib/a.ts`; writes `src/lib/b.ts`.',
          '',
          'O1. The reader keeps the path.',
          'O2. The writer stores the path.'
        ].join('\n')
      })
      const body = composeVibeBody({
        record,
        registry: [{ name: 'app', path: '.' }],
        changed: ['src/lib/a.ts', 'src/lib/b.ts']
      })
      expect(body).not.toContain('Data sources')
      const { checkDraft } = await import('@harness/workflow/tools/plan-draft/check.js')
      const report = await checkDraft(
        {
          schemaVersion: 1,
          tranche: 'vibe-sample',
          revision,
          reviewQuestionVersion: 'q1',
          singleIssue: true,
          tasks: [{ number: 1, issue: null, title: record.title, body, labels: ['vinaya/vibe'] }],
          scope: []
        } as PlanDraft,
        {
          milestoneSource: null,
          readLabel: (name) => name === 'vinaya/vibe',
          gate: { runIssueChecks: async () => [] },
          readPeers: () => ({ ok: true, value: { peers: [], capHit: false } })
        }
      )
      const blocking = [...report.tasks.flatMap((t) => t.findings), ...report.cross, ...report.coverage].filter(
        (e) => e.severity !== 'warning'
      )
      expect(blocking.map((e) => `${e.check}: ${e.message}`)).toEqual([])
      expect(report.blocking).toBe(false)
    } finally {
      process.chdir(before)
      process.env.PATH = saved.path
      if (saved.repo === undefined) delete process.env.VINAYA_REPO
      else process.env.VINAYA_REPO = saved.repo
      if (saved.github === undefined) delete process.env.GITHUB_REPOSITORY
      else process.env.GITHUB_REPOSITORY = saved.github
      rmSync(root, { recursive: true, force: true })
      rmSync(bin, { recursive: true, force: true })
    }
  })
})

describe('file names in the account no longer stop a ship', () => {
  const composed = (summary: string, accountApproved?: boolean) =>
    composeVibeBody({
      record: { title: 'Fix(lib): A reader keeps the path', summary, objectives: ['The reader keeps the path.'] },
      registry: [{ name: 'app', path: '.' }],
      changed: ['src/lib/a.ts'],
      accountApproved
    })
  const accountOf = (body: string) => boundaryAccount(body)

  it('file names in the account: a text and an XML file the tree does not hold pass the real whole-draft check', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vinaya-vibe-names-'))
    const before = process.cwd()
    try {
      git(root, 'init', '-q', '-b', 'main')
      git(root, 'config', 'user.email', 'a@example.com')
      git(root, 'config', 'user.name', 'A')
      mkdirSync(join(root, 'src', 'lib'), { recursive: true })
      writeFileSync(join(root, 'src', 'lib', 'a.ts'), 'export const a = 1\n')
      git(root, 'add', '.')
      git(root, 'commit', '-q', '-m', 'seed')
      process.chdir(root)

      const body = composed('The site serves a `robots.txt` and a ``sitemap.xml``.')
      expect(accountOf(body)).toBe('The site serves a robots.txt and a sitemap.xml.')
      const { checkDraft } = await import('@harness/workflow/tools/plan-draft/check.js')
      const report = await checkDraft(
        {
          schemaVersion: 1,
          tranche: 'vibe-sample',
          revision: git(root, 'rev-parse', 'HEAD'),
          reviewQuestionVersion: 'q1',
          singleIssue: true,
          tasks: [{ number: 1, issue: null, title: 'Fix(lib): A reader', body, labels: ['vinaya/vibe'] }],
          scope: []
        } as PlanDraft,
        {
          milestoneSource: null,
          readLabel: (name) => name === 'vinaya/vibe',
          gate: { runIssueChecks: async () => [] },
          readPeers: () => ({ ok: true, value: { peers: [], capHit: false } })
        }
      )
      const blocking = [...report.tasks.flatMap((t) => t.findings), ...report.cross, ...report.coverage].filter(
        (e) => e.severity !== 'warning'
      )
      expect(blocking.map((e) => `${e.check}: ${e.message}`)).toEqual([])
    } finally {
      process.chdir(before)
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('file names in the account: a path with a folder and a folder alone lose their backticks', () => {
    expect(accountOf(composed('It moves `public/robots.txt` into `src/app/`.'))).toBe(
      'It moves public/robots.txt into src/app/.'
    )
  })

  it('file names in the account: a call, a dotted identifier and a version keep their backticks', () => {
    const account = 'It calls `parse()` with `process.env` since `v1.5` and reads README.md.'
    expect(accountOf(composed(account.replace('README.md', '`README.md`')))).toBe(account)
  })

  it('file names in the account: composing again from the published account gives the same text', () => {
    const first = composed('A `` `robots.txt` `` and `a b` then `sitemap.xml`, `src/app` and `parse()`.')
    expect(composed(accountOf(first))).toBe(first)
  })

  it('file names in the account: an approved account is kept as published', () => {
    const account = 'The guide in `README.md` explains it.'
    expect(accountOf(composed(account, true))).toBe(account)
  })

  it('file names in the account: ship again keeps the account of an Issue published with a backticked file', async () => {
    const w = world()
    await shipFirst(w, 'claude')
    const published = w.issues.get(ISSUE)
    if (!published) throw new Error('no published Issue')
    w.issues.set(ISSUE, {
      ...published,
      body: published.body.replace('It reads no configuration.', 'It reads no `package.json`.')
    })
    commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('updated')
    expect(w.issues.get(ISSUE)?.body).toContain('It reads no `package.json`.')
  })
})

/** Commits `content` at `path` on the branch to ship and returns the new head. */
function commitOnBranch(w: World, path: string, content: string): string {
  mkdirSync(dirname(join(w.work, path)), { recursive: true })
  writeFileSync(join(w.work, path), content)
  git(w.work, 'add', path)
  git(w.work, 'commit', '-m', `add ${path}`)
  return git(w.work, 'rev-parse', 'HEAD')
}

/** Ships the branch the first time on `agent`, to an open, reviewed pull request, and returns how many calls that made. */
async function shipFirst(w: World, agent: 'claude' | 'codex'): Promise<number> {
  expect((await runVibeShip({ agent }, w.deps)).kind).toBe('stopped')
  const opened = await runVibeShip({ approve: FINGERPRINT }, w.deps)
  expect(opened.kind, opened.message).toBe('opened')
  return w.calls.length
}

const TASK_BRANCH = `task/issue-${ISSUE}`
const isUpdateStep = (call: string) =>
  call === 'program task-brief --issue --body-file' || call === 'program pr-report --push --body-file'

describe('vibe ship with its real install step, where there is or is no package.json', () => {
  /** The real install step, whose program start is recorded in place of being run. */
  function realInstall(w: World, status = 0): { command: string; args: readonly string[]; cwd: string }[] {
    const started: { command: string; args: readonly string[]; cwd: string }[] = []
    w.deps.install = (checkout) =>
      installShipDependencies(checkout, (command, args, cwd) => {
        started.push({ command, args, cwd })
        return { status, stdout: '', stderr: status === 0 ? '' : 'lockfile is frozen' }
      })
    return started
  }

  it('opens and updates a pull request for a worktree with only Cargo.toml and no package.json', async () => {
    const w = world()
    const started = realInstall(w)
    commitOnBranch(w, 'Cargo.toml', '[package]\n')
    await shipFirst(w, 'claude')
    expect(git(w.remote, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)).toBe(git(w.work, 'rev-parse', 'HEAD'))
    const head = commitOnBranch(w, 'docs/guide.md', 'the guide\n')
    // An uncommitted package.json where the person stands: only the worktree that would be installed counts.
    writeFileSync(join(w.work, 'package.json'), '{}\n')
    const result = await runVibeShip({ agent: 'claude', adds: ['The guide explains the glow.'] }, w.deps)
    expect(result.kind, result.message).toBe('updated')
    expect(git(w.remote, 'rev-parse', `refs/heads/task/issue-${ISSUE}`)).toBe(head)
    expect(started).toEqual([])
  })

  it('runs the Bun install in its own worktree when the commit has a package.json', async () => {
    const w = world()
    const started = realInstall(w)
    commitOnBranch(w, 'package.json', '{}\n')
    await shipFirst(w, 'claude')
    expect(started.map(({ command, args }) => [command, ...args])).toEqual([['bun', 'install', '--frozen-lockfile']])
    expect(started[0]?.cwd).not.toBe(w.work)
    expect(started[0]?.cwd).not.toBe(w.main)
  })

  it('refuses before the push when the install fails in a worktree with a package.json, unlike no package.json', async () => {
    const w = world()
    const started = realInstall(w, 1)
    commitOnBranch(w, 'package.json', '{}\n')
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('installing its dependencies failed')
    expect(started).toHaveLength(1)
    expect(() => git(w.remote, 'rev-parse', '--verify', `refs/heads/task/issue-${ISSUE}`)).toThrow()
  })
})

describe('vibe ship again on a branch whose pull request is open', () => {
  for (const agent of ['claude', 'codex'] as const) {
    it(`on ${agent}, ship again updates the one Issue and the one pull request to the last commit`, async () => {
      const w = world()
      const before = await shipFirst(w, agent)
      const head = commitOnBranch(w, 'docs/guide.md', 'the guide\n')
      // A paragraph the person wrote in the pull request, and a trial file beside the commit.
      if (w.pull) w.pull.body = `${w.pull.body}\nA paragraph I wrote by hand.\n`
      writeFileSync(join(w.work, 'src', 'trial.ts'), 'CHECK_ERROR\n')
      writeFileSync(join(w.work, 'src', 'feature.ts'), 'an uncommitted edit\n')

      const result = await runVibeShip({ agent, adds: ['The guide explains the glow.'] }, w.deps)
      expect(result.kind, result.message).toBe('updated')
      expect(w.calls.slice(before)).toEqual([
        'program task-brief --issue --body-file',
        'install',
        'program pr-report --push --body-file'
      ])
      // No Planner, no second Issue, no second pull request.
      expect(w.calls.filter((c) => c.startsWith('dispatch'))).toHaveLength(1)
      expect(w.calls.filter((c) => c.startsWith('publish'))).toHaveLength(1)
      expect(w.calls.filter((c) => c === 'program pr create')).toHaveLength(1)
      // The Issue keeps its account and outcomes, gains the sentence and the new folder.
      const issue = w.issues.get(ISSUE)?.body ?? ''
      expect(issue).toContain('O1. The page shines once the feature is on.')
      expect(issue).toContain('O3. The guide explains the glow.')
      expect(issue).toContain('in: *, apps/cli, docs, src')
      expect(issue).toContain('`docs/guide.md`')
      expect(issue).toContain('Adds the shine feature so the page can glow. It reads no configuration.')
      expect(result.message).toContain('`docs`')
      expect(result.message).toContain('Added outcome O3. The guide explains the glow.')
      // The pushed commit, from a worktree on the task branch, holds no uncommitted file.
      expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(head)
      expect(w.programCwds.pushedBranch).toBe(TASK_BRANCH)
      expect(git(w.remote, 'ls-tree', '-r', '--name-only', head)).not.toContain('src/trial.ts')
      expect(git(w.remote, 'show', `${head}:src/feature.ts`)).toBe('export const shine = true')
      expect(readFileSync(join(w.work, 'src', 'trial.ts'), 'utf8')).toBe('CHECK_ERROR\n')
      expect(readFileSync(join(w.work, 'src', 'feature.ts'), 'utf8')).toBe('an uncommitted edit\n')
      // The pull request text: the marked parts are fresh, the hand-written paragraph stays.
      const body = w.pull?.body ?? ''
      expect(body).toContain(`Head: ${head}`)
      expect(body).toContain('A paragraph I wrote by hand.')
      expect(body).toContain(`Closes #${ISSUE}`)
      expect(body).toContain('**Project:** cli, vinaya')
      // The review ran on the new commit with this agent; the local branch the command made is gone.
      expect(w.reviews.at(-1)).toBe(`7 ${agent}`)
      expect(w.reviewed.has(`7 ${head}`)).toBe(true)
      expect(git(w.work, 'branch', '--list', TASK_BRANCH)).toBe('')
      expect(result.message).toContain(`Required checks on ${head}: still running.`)
    })
  }

  /** The live review check over an in-memory tracker holding the Issue, its comments written at `at`. */
  async function coversFromTracker(
    w: World,
    options: { brief?: string; verdictsAt: string; verdictHead: string; faults?: MemoryTrackerOptions['faults'] }
  ): Promise<void> {
    const tracker = createMemoryTracker({
      reference: () => String(ISSUE),
      now: () => options.brief ?? '2026-12-01T00:00:00Z',
      faults: options.faults
    })
    await tracker.createTask({ title: 'The Issue' })
    if (options.brief !== undefined) await tracker.postComment(String(ISSUE), '<!-- vinaya:brief:v1 -->\nThe brief.')
    w.deps.reviewCovers = (pr, issue, head) =>
      readReviewCovers(pr, issue, head, {
        source: async () => tracker,
        pullRequestComments: async () =>
          ['APPROVE', 'PASS'].map((verdict) => ({
            body: `VERDICT: ${verdict}\n\nJudged head: ${options.verdictHead}`,
            created_at: options.verdictsAt,
            user: { login: 'principal-login' }
          })),
        principals: () => ['principal-login']
      })
  }

  const LATER = '2026-12-02T00:00:00Z'
  const coverage: [string, Omit<Parameters<typeof coversFromTracker>[1], 'verdictHead'>, boolean, boolean][] = [
    ['newer than the brief', { brief: '2026-12-01T00:00:00Z', verdictsAt: LATER }, false, false],
    // The same instant a second apart in another written form: compared as times, not as text.
    ['older than the brief', { brief: '2026-12-02T00:00:00.500Z', verdictsAt: LATER }, false, true],
    ['for another commit', { brief: '2026-12-01T00:00:00Z', verdictsAt: LATER }, true, true],
    ['on an Issue without a frozen brief', { verdictsAt: LATER }, false, false],
    [
      'on an Issue whose comments cannot be read',
      { verdictsAt: LATER, faults: { listComments: 'no answer' } },
      false,
      true
    ]
  ]
  for (const [name, options, otherCommit, reviews] of coverage) {
    it(`${reviews ? 'starts a new review' : 'starts no review'} with verdicts ${name}`, async () => {
      const w = world()
      await shipFirst(w, 'claude')
      const head = commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
      await coversFromTracker(w, { ...options, verdictHead: otherCommit ? 'f'.repeat(40) : head })
      const before = w.reviews.length
      const result = await runVibeShip({ agent: 'claude' }, w.deps)
      expect(result.kind, result.message).toBe('updated')
      expect(w.reviews).toHaveLength(before + (reviews ? 1 : 0))
    })
  }

  it('reads the title and text of the Issue from the tracker, and answers nothing for one it cannot read', async () => {
    const tracker = createMemoryTracker({ reference: () => String(ISSUE) })
    await tracker.createTask({ title: 'The Issue', body: 'Its text.' })
    expect(await readShippedIssue(ISSUE, async () => tracker)).toEqual({ title: 'The Issue', body: 'Its text.' })
    expect(await readShippedIssue(ISSUE + 1, async () => tracker)).toBeNull()
    const down = createMemoryTracker({ faults: { getTask: 'no answer' } })
    expect(await readShippedIssue(ISSUE, async () => down)).toBeNull()
  })

  it('ship again without --adds keeps the outcomes as published', async () => {
    const w = world()
    await shipFirst(w, 'claude')
    commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('updated')
    const issue = w.issues.get(ISSUE)?.body ?? ''
    expect(issue).toContain('O2. The glow is off by default.')
    expect(issue).not.toContain('O3.')
    expect(issue).toContain('`src/more.ts`')
  })

  it('ship again with an --adds sentence the Issue already holds adds nothing', async () => {
    const w = world()
    await shipFirst(w, 'claude')
    commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    await runVibeShip({ agent: 'claude', adds: ['The page shines  once the feature is on.'] }, w.deps)
    expect(w.issues.get(ISSUE)?.body ?? '').not.toContain('O3.')
  })

  it('ship again on an unchanged branch repeats no step', async () => {
    const w = world()
    await shipFirst(w, 'claude')
    commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('updated')
    const calls = w.calls.length
    const reviews = w.reviews.length
    const again = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(again.kind, again.message).toBe('updated')
    expect(w.calls.slice(calls)).toEqual([])
    expect(w.reviews).toHaveLength(reviews)
    expect(again.message).toContain('already')
  })

  const stops: [string, (w: World) => () => void, string[]][] = [
    [
      'after the Issue update',
      (w) => {
        const install = w.deps.install
        let fail = true
        w.deps.install = (checkout) => {
          if (!fail) return install(checkout)
          fail = false
          return { status: 1, stdout: '', stderr: 'the registry is down' }
        }
        return () => {}
      },
      ['install', 'program pr-report --push --body-file']
    ],
    [
      'after the push',
      (w) => {
        const runProgram = w.deps.runProgram
        let fail = true
        w.deps.runProgram = (name, args, cwd) => {
          if (name === 'pr-report' && fail) {
            fail = false
            return { status: 1, stdout: '', stderr: 'the checks could not run' }
          }
          return runProgram(name, args, cwd)
        }
        return () => {}
      },
      ['install', 'program pr-report --push --body-file']
    ],
    [
      'after the pull request text',
      (w) => {
        const review = w.deps.review
        let fail = true
        w.deps.review = async (pr, agent) => {
          if (!fail) return review(pr, agent)
          fail = false
          return { kind: 'refused', message: 'the reviewer could not start' }
        }
        return () => {}
      },
      []
    ]
  ]
  for (const [step, arrange, rerunCalls] of stops) {
    it(`a ship again that stopped ${step} is finished by the next run with no step repeated`, async () => {
      const w = world()
      await shipFirst(w, 'claude')
      const head = commitOnBranch(w, 'docs/guide.md', 'the guide\n')
      arrange(w)
      const stopped = await runVibeShip({ agent: 'claude', adds: ['The guide explains the glow.'] }, w.deps)
      expect(stopped.message).toContain('vinaya vibe ship --agent claude --adds "The guide explains the glow."')
      const calls = w.calls.length
      const reviews = w.reviews.length
      const finished = await runVibeShip({ agent: 'claude', adds: ['The guide explains the glow.'] }, w.deps)
      expect(finished.kind, finished.message).toBe('updated')
      expect(w.calls.slice(calls).filter((c) => c !== 'install' || rerunCalls.includes('install'))).toEqual(rerunCalls)
      expect(w.reviews).toHaveLength(reviews + 1)
      expect(w.issues.get(ISSUE)?.body.match(/^O3\./gm)).toHaveLength(1)
      expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(head)
      expect(w.pull?.body).toContain(`Head: ${head}`)
      expect(w.reviewed.has(`7 ${head}`)).toBe(true)
    })
  }

  it('ship again stops on a newly changed protected path with a fingerprint, and continues with it', async () => {
    const w = world()
    await shipFirst(w, 'claude')
    const before = git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)
    const head = commitOnBranch(w, '.github/workflows/glow.yml', 'name: glow\n')
    const calls = w.calls.length
    const stopped = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(stopped.kind, stopped.message).toBe('stopped')
    expect(stopped.message).toContain('- .github/workflows/glow.yml')
    const fingerprint = /Fingerprint: (\S+)/.exec(stopped.message)?.[1] as string
    expect(stopped.message).toContain(`vinaya vibe ship --approve ${fingerprint}`)
    // Nothing was written before the approval.
    expect(w.calls.slice(calls)).toEqual([])
    expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(before)

    // A wrong fingerprint writes nothing either; the printed one continues the update.
    expect((await runVibeShip({ agent: 'claude', approve: 'not-it' }, w.deps)).kind).toBe('stopped')
    expect(w.calls.slice(calls)).toEqual([])
    const approved = await runVibeShip({ approve: fingerprint }, w.deps)
    expect(approved.kind, approved.message).toBe('updated')
    expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(head)
    expect(w.issues.get(ISSUE)?.body).toContain('`.github/workflows/glow.yml`')
    // Once on the Issue the path is no longer new: a later update asks for nothing.
    commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    // Each update records the work too, leaving out the Planner that drafted the first ship.
    expect(w.recorded.at(-1)).toMatchObject({ issue: ISSUE, head, branch: 'feature/shine', sources: [] })
    expect(w.recorded.at(-1)?.dispatched).toHaveLength(1)
    expect((await runVibeShip({ agent: 'claude', sources: ['specs/glow.md'] }, w.deps)).kind).toBe('updated')
    expect(w.recorded.at(-1)?.sources).toEqual(['specs/glow.md'])
  })

  it('asks no update for a protected path without a file ending that the first ship approved', async () => {
    const w = world()
    commitOnBranch(w, '.github/CODEOWNERS', '* @someone\n')
    await shipFirst(w, 'claude')
    const head = commitOnBranch(w, '.github/CODEOWNERS', '* @someone-else\n')
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('updated')
    expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(head)
  })

  it('asks once for a protected path without a file ending that an update approved', async () => {
    const w = world()
    await shipFirst(w, 'claude')
    commitOnBranch(w, '.vinaya/doc-owners', 'src/** docs/guide.md\n')
    const stopped = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(stopped.kind, stopped.message).toBe('stopped')
    const fingerprint = /Fingerprint: (\S+)/.exec(stopped.message)?.[1] as string
    expect((await runVibeShip({ approve: fingerprint }, w.deps)).kind).toBe('updated')
    const head = commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    const next = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(next.kind, next.message).toBe('updated')
    expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(head)
  })

  const owners = '.github/CODEOWNERS'
  const unlisted: [string, (body: string) => string][] = [
    ['the Issue does not list', (body) => body.replace('Pinned files:', `Pinned files: \`${owners}.md\`,`)],
    [
      'the Issue names only in its account',
      (body) =>
        body.replace(
          '**Boundary** — ',
          `**Boundary** — Reads from \`Pinned files:\` to \`Out:\`, as in Pinned files: \`${owners}\`. `
        )
    ],
    ['the Issue names only after `Out:`', (body) => body.replace(/(\*\*Boundary\*\*.*)/, `$1 Out: \`${owners}\`.`)]
  ]
  for (const [name, edit] of unlisted) {
    it(`stops on a protected path without a file ending that ${name}, writing nothing`, async () => {
      const w = world()
      await shipFirst(w, 'claude')
      const issue = w.issues.get(ISSUE) as { title: string; body: string }
      const body = edit(issue.body)
      expect(body).not.toBe(issue.body)
      w.issues.set(ISSUE, { ...issue, body })
      const before = git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)
      commitOnBranch(w, owners, '* @someone\n')
      const calls = w.calls.length
      const result = await runVibeShip({ agent: 'claude' }, w.deps)
      expect(result.kind, result.message).toBe('stopped')
      expect(result.message).toContain(`- ${owners}\n`)
      expect(result.message).toMatch(/Fingerprint: \S+/)
      expect(w.calls.slice(calls)).toEqual([])
      expect(w.issues.get(ISSUE)?.body).toBe(body)
      expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(before)
    })
  }

  it('a ship again fingerprint is invalid once the branch changes', async () => {
    const w = world()
    await shipFirst(w, 'claude')
    commitOnBranch(w, '.github/workflows/glow.yml', 'name: glow\n')
    const stopped = await runVibeShip({ agent: 'claude' }, w.deps)
    const fingerprint = /Fingerprint: (\S+)/.exec(stopped.message)?.[1] as string
    commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    const calls = w.calls.length
    const result = await runVibeShip({ agent: 'claude', approve: fingerprint }, w.deps)
    expect(result.kind).toBe('stopped')
    expect(result.message).toContain(`The fingerprint ${fingerprint} is not this update's`)
    expect(w.calls.slice(calls)).toEqual([])
  })

  const refusals: [string, (w: World) => VibeShipDeps, string][] = [
    [
      'a rewritten branch',
      (w) => {
        git(w.work, 'reset', '--hard', 'main')
        commitOnBranch(w, 'src/other.ts', 'export const other = 1\n')
        return w.deps
      },
      'does not descend from the commit'
    ],
    [
      'a merged pull request',
      (w) => {
        if (w.pull) w.pull.state = 'merged'
        commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
        return w.deps
      },
      'is merged'
    ],
    [
      'a closed pull request',
      (w) => {
        if (w.pull) w.pull.state = 'closed'
        commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
        return w.deps
      },
      'is closed'
    ],
    [
      'a stranger',
      (w) => {
        commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
        return { ...w.deps, readActor: async () => 'someone-else' }
      },
      'someone-else'
    ],
    [
      'a dispatched session',
      (w) => {
        commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
        return { ...w.deps, env: { VINAYA_ROLE: 'developer' } }
      },
      'VINAYA_ROLE'
    ]
  ]
  for (const [name, arrange, reason] of refusals) {
    it(`ship again refuses ${name}, writing nothing`, async () => {
      const w = world()
      await shipFirst(w, 'codex')
      const pushed = git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)
      const issue = w.issues.get(ISSUE)?.body
      const deps = arrange(w)
      const calls = w.calls.length
      const result = await runVibeShip({ agent: 'codex', adds: ['A new behavior.'] }, deps)
      expect(result.kind).toBe('refused')
      expect(result.message).toContain(reason)
      expect(w.calls.slice(calls).filter(isUpdateStep)).toEqual([])
      expect(w.calls.filter((c) => c.startsWith('dispatch'))).toHaveLength(1)
      expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(pushed)
      expect(w.issues.get(ISSUE)?.body).toBe(issue)
    })
  }

  it('ship again from a worktree on the task branch itself keeps that branch', async () => {
    const w = world()
    await shipFirst(w, 'claude')
    // The person continues on the pushed branch, named for its Issue, with no ship record or stored draft.
    git(w.work, 'switch', '-c', TASK_BRANCH)
    w.drafts.clear()
    const head = commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('updated')
    expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(head)
    expect(git(w.work, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(TASK_BRANCH)
    expect(git(w.work, 'rev-parse', TASK_BRANCH)).toBe(head)
  })

  it('--adds on a branch with no published Issue is refused before any Planner starts', async () => {
    const w = world()
    const result = await runVibeShip({ agent: 'claude', adds: ['A new behavior.'] }, w.deps)
    expect(result.kind).toBe('refused')
    expect(w.calls).toEqual([])
  })
})

describe('vibe ship on a published Issue that got no review record', () => {
  it('stops before a brief is frozen, shows the warnings, and goes on after the repair', async () => {
    const w = world()
    let changed = true
    const printed: string[] = []
    const planner = w.deps.planner
    w.deps.out = (line) => printed.push(line)
    w.deps.planner = (cwd) => {
      const seat = planner(cwd)
      return {
        ...seat,
        call: async (tool, args) => {
          const answer = await seat.call(tool, args)
          if (tool !== 'plan_publish' || !answer.ok) return answer
          const missing = {
            task: 1,
            issue: ISSUE,
            check: 'plan-publish',
            message: `Issue #${ISSUE} of task 1 differs from the approved text`,
            recovery: `Edit Issue #${ISSUE} to match the preview.`
          }
          const warnings = [{ check: 'gate', message: 'an ordinary remark', recovery: 'none' }]
          return {
            ok: true,
            result: {
              ...answer.result,
              warnings: changed ? [...warnings, missing] : warnings,
              withoutReviewRecord: changed ? [missing] : []
            }
          }
        }
      }
    }
    await runVibeShip({ agent: 'claude' }, w.deps)
    printed.length = 0
    const stopped = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(stopped.kind).toBe('refused')
    expect(stopped.message).toContain(`Issue #${ISSUE} of task 1 differs`)
    expect(stopped.message).toContain(`vinaya vibe ship --approve ${FINGERPRINT}`)
    expect(printed).toEqual(['Warning: an ordinary remark'])
    expect(w.calls).not.toContain('program task-brief --issue')

    changed = false
    printed.length = 0
    const resumed = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(resumed.kind, resumed.message).toBe('opened')
    expect(printed).toContain('Warning: an ordinary remark')
    expect(w.calls).toContain('program task-brief --issue')
  })
})

describe('a refused first ship, run again', () => {
  const recordFile = (w: World) => join(w.runtime, 'vibe-ship', `${vibeDraftName('feature/shine')}.json`)
  const onHost = (w: World): string =>
    git(w.remote, 'for-each-ref', '--format=%(objectname)', `refs/heads/${TASK_BRANCH}`)

  /** A pre-push hook that runs `body` while the returned flag file exists. */
  function hookWhileFlag(w: World, body: readonly string[]): string {
    const flag = join(dirname(w.remote), 'refuse-push')
    const hooks = join(git(w.main, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(
      join(hooks, 'pre-push'),
      ['#!/bin/sh', 'read lref lsha rref rsha', `if [ -f "${flag}" ]; then`, ...body, 'fi', 'exit 0', ''].join('\n'),
      { mode: 0o755 }
    )
    writeFileSync(flag, '')
    return flag
  }

  /** Makes each first ship fail before a commit arrives; each returns what lets the next one through. */
  const stoppers: [string, string, (w: World) => () => void][] = [
    [
      'a hook that refuses the push',
      'pushing',
      (w) => {
        const flag = hookWhileFlag(w, ['exit 1'])
        return () => rmSync(flag, { force: true })
      }
    ],
    [
      'an install that fails',
      'installing its dependencies failed',
      (w) => {
        const install = w.deps.install
        w.deps.install = () => ({ status: 1, stdout: '', stderr: 'lockfile is frozen' })
        return () => {
          w.deps.install = install
        }
      }
    ]
  ]

  /** A first ship of the drafted commit whose push the hook refused. */
  async function refusedFirst(w: World): Promise<() => void> {
    const repair = (stoppers[0] as (typeof stoppers)[number])[2](w)
    await runVibeShip({ agent: 'claude' }, w.deps)
    const refused = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(refused.kind, refused.message).toBe('refused')
    expect(onHost(w)).toBe('')
    return repair
  }

  function expectOneShipOf(w: World, head: string, agent: string): void {
    expect(onHost(w)).toBe(head)
    expect(w.calls.filter((c) => c.startsWith('dispatch'))).toHaveLength(1)
    expect(w.calls.filter((c) => c.startsWith('publish'))).toHaveLength(1)
    expect(w.calls.filter((c) => c === 'program pr create')).toHaveLength(1)
    expect(w.reviews).toEqual([`7 ${agent}`])
    expect(w.reviewed.has(`7 ${head}`)).toBe(true)
  }

  for (const agent of ['claude', 'codex'] as const) {
    for (const [name, reason, stop] of stoppers) {
      for (const times of [1, 2]) {
        it(`on ${agent}, after ${name} ${times} time(s), ships the fixing commit`, async () => {
          const w = world()
          const repair = stop(w)
          await runVibeShip({ agent }, w.deps)
          let head = ''
          for (let i = 1; i <= times; i++) {
            const refused = await runVibeShip({ approve: FINGERPRINT }, w.deps)
            expect(refused.message).toContain(reason)
            head = commitOnBranch(w, `docs/fix-${i}.md`, 'fixed\n')
          }
          repair()
          const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
          expect(result.kind, result.message).toBe('opened')
          expectOneShipOf(w, head, agent)
          const issue = w.issues.get(ISSUE)?.body ?? ''
          expect(issue).toContain('in: *, apps/cli, docs, src')
          expect(issue).toContain(`\`docs/fix-${times}.md\``)
          expect(issue).toContain('O2. The glow is off by default.')
          expect(issue).not.toContain('O3.')
          expect(w.programCwds.body).toContain('**Project:** cli, vinaya')
          expect(result.message).toContain(`Required checks on ${head}: still running.`)
        })
      }
    }
  }

  it('writes no Issue update when the branch did not move', async () => {
    const w = world()
    const repair = await refusedFirst(w)
    repair()
    const calls = w.calls.length
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(w.calls.slice(calls)).toEqual(['install', 'program pr-report --write', 'program pr create'])
  })

  it('brings the Issue back level when the person returns to the drafted commit', async () => {
    const w = world()
    const repair = await refusedFirst(w)
    const drafted = git(w.work, 'rev-parse', 'HEAD')
    commitOnBranch(w, 'docs/fix.md', 'fixed\n')
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).kind).toBe('refused')
    expect(w.issues.get(ISSUE)?.body).toContain('`docs/fix.md`')
    git(w.work, 'reset', '--hard', drafted)
    repair()
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(w.issues.get(ISSUE)?.body).not.toContain('docs')
    expectOneShipOf(w, drafted, 'claude')
  })

  it('a later commit that fails its checks writes nothing', async () => {
    const w = world()
    const repair = await refusedFirst(w)
    repair()
    commitOnBranch(w, 'src/broken.ts', 'CHECK_ERROR\n')
    const record = readFileSync(recordFile(w), 'utf8')
    const issue = w.issues.get(ISSUE)?.body
    const calls = w.calls.length
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('ui-rules: src/broken.ts breaks a UI rule')
    expect(w.calls.slice(calls)).toEqual([])
    expect(w.issues.get(ISSUE)?.body).toBe(issue)
    expect(readFileSync(recordFile(w), 'utf8')).toBe(record)
    expect(onHost(w)).toBe('')
  })

  it('a newly changed protected path stops with a fingerprint and continues with it', async () => {
    const w = world()
    const repair = await refusedFirst(w)
    const head = commitOnBranch(w, '.github/workflows/glow.yml', 'name: glow\n')
    const issue = w.issues.get(ISSUE)?.body
    const calls = w.calls.length
    const stopped = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(stopped.kind, stopped.message).toBe('stopped')
    expect(stopped.message).toContain('- .github/workflows/glow.yml')
    const fingerprint = /Fingerprint: (\S+)/.exec(stopped.message)?.[1] as string
    expect(w.calls.slice(calls)).toEqual([])
    expect(w.issues.get(ISSUE)?.body).toBe(issue)

    // The printed fingerprint continues, again after another refused push; so does the draft's own.
    expect((await runVibeShip({ approve: fingerprint }, w.deps)).message).toContain('pushing')
    expect((await runVibeShip({ approve: fingerprint }, w.deps)).message).toContain('pushing')
    repair()
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expectOneShipOf(w, head, 'claude')
  })

  it('ships the recorded commit the host already holds after a lost answer, although the branch moved', async () => {
    const w = world()
    const flag = hookWhileFlag(w, ['git push --no-verify origin "$lsha:$rref"', 'exit 1'])
    const head = git(w.work, 'rev-parse', 'HEAD')
    await runVibeShip({ agent: 'claude' }, w.deps)
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('pushing')
    expect(onHost(w)).toBe(head)
    rmSync(flag)
    git(w.work, 'reset', '--hard', 'main')
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expectOneShipOf(w, head, 'claude')
  })

  const unsafeHosts: [string, string, (w: World) => void][] = [
    [
      'an unreadable code host',
      'could not be read from the code host',
      (w) => {
        const remote = resolveRemoteDefaultBranch(w.work)
        w.deps.remoteDefault = () => remote
        git(w.work, 'remote', 'set-url', 'origin', join(dirname(w.remote), 'gone.git'))
      }
    ],
    [
      'a commit the ship did not record on the task branch',
      'this ship did not record',
      (w) => {
        git(w.remote, 'update-ref', `refs/heads/${TASK_BRANCH}`, git(w.remote, 'rev-parse', 'refs/heads/main'))
      }
    ]
  ]
  for (const [name, reason, arrange] of unsafeHosts) {
    it(`${name} pushes nothing and keeps the record`, async () => {
      const w = world()
      const repair = await refusedFirst(w)
      repair()
      arrange(w)
      const record = readFileSync(recordFile(w), 'utf8')
      const host = onHost(w)
      const calls = w.calls.length
      const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
      expect(result.kind).toBe('refused')
      expect(result.message).toContain(reason)
      expect(w.calls.slice(calls)).toEqual([])
      expect(readFileSync(recordFile(w), 'utf8')).toBe(record)
      expect(onHost(w)).toBe(host)
    })
  }
})

describe('a first ship that stopped after its push, run again', () => {
  const recordFile = (w: World) => join(w.runtime, 'vibe-ship', `${vibeDraftName('feature/shine')}.json`)
  const readRecord = (w: World) => JSON.parse(readFileSync(recordFile(w), 'utf8')) as Record<string, unknown>
  const onHost = (w: World): string =>
    git(w.remote, 'for-each-ref', '--format=%(objectname)', `refs/heads/${TASK_BRANCH}`)
  const headOf = (w: World): string => git(w.work, 'rev-parse', 'HEAD')
  const requiredCiLine = readyCiPlanCommand({ workflow: READY_TESTS_WORKFLOW, check: READY_TESTS_CHECK })

  /**
   * A pre-push hook that refuses an empty list of commits, as a push of a commit the host already holds hands it. It
   * logs each list it is given; while `refuse` exists it refuses, and while `lose` exists the commit arrives and the
   * push still fails. With `defer` it leaves the record the real hook leaves for a push that left its tests to CI.
   */
  function hook(w: World, opts: { defer?: boolean } = {}) {
    const root = dirname(w.remote)
    const [log, refuse, lose] = ['push-log', 'refuse-push', 'lose-answer'].map((name) => join(root, name)) as [
      string,
      string,
      string
    ]
    const hooks = join(git(w.main, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(
      join(hooks, 'pre-push'),
      [
        '#!/bin/sh',
        `if ! read lref lsha rref rsha; then echo empty >> "${log}"; exit 1; fi`,
        `echo "$lsha" >> "${log}"`,
        `if [ -f "${refuse}" ]; then exit 1; fi`,
        `if [ -f "${lose}" ]; then git push --no-verify origin "$lsha:$rref"; exit 1; fi`,
        ...(opts.defer
          ? [
              'record="$(git rev-parse --git-path vinaya/ready-tests-deferred.json)"',
              'mkdir -p "$(dirname "$record")"',
              `printf '{"version":1,"kind":"ship","head":"%s","branch":"${TASK_BRANCH}","runId":"${shipRunId(ISSUE)}","workflow":"${READY_TESTS_WORKFLOW}","check":"${READY_TESTS_CHECK}","recordedAt":"now"}\\n' "$lsha" > "$record"`
            ]
          : []),
        'exit 0',
        ''
      ].join('\n'),
      { mode: 0o755 }
    )
    return {
      pushes: (): string[] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []),
      refuse: (on: boolean) => (on ? writeFileSync(refuse, '') : rmSync(refuse, { force: true })),
      lose: (on: boolean) => (on ? writeFileSync(lose, '') : rmSync(lose, { force: true }))
    }
  }

  /**
   * The report program's stand-in: it fails until `repair` is called, and, like the real one, refuses a line that
   * leaves tests to CI when its checkout holds no deferred-tests record for the commit there.
   */
  function report(w: World) {
    let failing = true
    const runProgram = w.deps.runProgram
    w.deps.runProgram = (name, args, cwd) => {
      const result = runProgram(name, args, cwd)
      if (name !== 'pr-report' || args[0] !== '--write') return result
      const body = readFileSync(args[1] as string, 'utf8')
      const head = git(cwd, 'rev-parse', 'HEAD')
      if (body.includes('required-ci') && readDeferredTestsRecord(cwd, { head }) === null)
        return { status: 1, stdout: '', stderr: 'no deferred-tests record names this head' }
      return failing ? { status: 1, stdout: '', stderr: 'a check failed' } : result
    }
    return {
      repair: () => {
        failing = false
      }
    }
  }

  /** A first ship whose push arrived and whose report then failed. */
  async function stoppedAfterPush(w: World, agent: 'claude' | 'codex' = 'claude') {
    const program = report(w)
    await runVibeShip({ agent }, w.deps)
    const head = headOf(w)
    const stopped = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(stopped.message).toContain('filling the evidence failed')
    expect(onHost(w)).toBe(head)
    return { head, repair: program.repair }
  }

  async function opens(w: World, head: string, agent = 'claude') {
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    expect(onHost(w)).toBe(head)
    expect(w.calls.filter((c) => c === 'program pr create')).toHaveLength(1)
    expect(w.reviews).toEqual([`7 ${agent}`])
    expect(w.reviewed.has(`7 ${head}`)).toBe(true)
    return result
  }

  for (const agent of ['claude', 'codex'] as const) {
    it(`on ${agent}, ships a correcting commit with the Issue and the brief brought level`, async () => {
      const w = world()
      const { repair } = await stoppedAfterPush(w, agent)
      const head = commitOnBranch(w, 'docs/fix.md', 'fixed\n')
      repair()
      const calls = w.calls.length
      await opens(w, head, agent)
      expect(w.calls.slice(calls)).toContain('program task-brief --issue --body-file')
      expect(w.issues.get(ISSUE)?.body).toContain('`docs/fix.md`')
      expect(w.checkRuns.at(-1)?.commit).toBe(head)
    })

    it(`on ${agent}, a correction that newly changes a protected path stops with a fingerprint first`, async () => {
      const w = world()
      const { head: first, repair } = await stoppedAfterPush(w, agent)
      const head = commitOnBranch(w, '.github/workflows/glow.yml', 'name: glow\n')
      repair()
      const issue = w.issues.get(ISSUE)?.body
      const stopped = await runVibeShip({ approve: FINGERPRINT }, w.deps)
      expect(stopped.kind, stopped.message).toBe('stopped')
      expect(stopped.message).toContain('- .github/workflows/glow.yml')
      expect(onHost(w)).toBe(first)
      expect(w.issues.get(ISSUE)?.body).toBe(issue)
      const fingerprint = /Fingerprint: (\S+)/.exec(stopped.message)?.[1] as string
      const result = await runVibeShip({ approve: fingerprint }, w.deps)
      expect(result.kind, result.message).toBe('opened')
      expect(onHost(w)).toBe(head)
    })

    it(`on ${agent}, a correction that fails its checks writes nothing`, async () => {
      const w = world()
      const { head: first, repair } = await stoppedAfterPush(w, agent)
      commitOnBranch(w, 'src/broken.ts', 'CHECK_ERROR\n')
      repair()
      const record = readFileSync(recordFile(w), 'utf8')
      const issue = w.issues.get(ISSUE)?.body
      const calls = w.calls.length
      const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
      expect(result.message).toContain('ui-rules: src/broken.ts breaks a UI rule')
      expect(w.calls.slice(calls)).toEqual([])
      expect(w.issues.get(ISSUE)?.body).toBe(issue)
      expect(readFileSync(recordFile(w), 'utf8')).toBe(record)
      expect(onHost(w)).toBe(first)
    })
  }

  it('names the commit it keeps and why when the branch no longer descends from it', async () => {
    const w = world()
    const { head, repair } = await stoppedAfterPush(w)
    git(w.work, 'commit', '--amend', '-m', 'rewritten')
    const rewritten = headOf(w)
    repair()
    const result = await opens(w, head)
    expect(result.message).toContain(`Shipping ${head}, which this ship already sent to \`${TASK_BRANCH}\``)
    expect(result.message).toContain(`not the last commit ${rewritten}: the last commit does not descend from it`)
  })

  it('judges the kept commit, not the branch, when the Issue has to return to it', async () => {
    const w = world()
    const pushes = hook(w)
    const { head, repair } = await stoppedAfterPush(w)
    commitOnBranch(w, 'docs/fix.md', 'fixed\n')
    pushes.refuse(true)
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('pushing')
    git(w.work, 'reset', '--hard', 'main')
    pushes.refuse(false)
    repair()
    await opens(w, head)
    expect(w.checkRuns.at(-1)?.commit).toBe(head)
    expect(w.issues.get(ISSUE)?.body).not.toContain('docs')
  })

  for (const defer of [true, false]) {
    it(`does not push a finished commit again, with its tests ${defer ? 'left to CI' : 'run here'}`, async () => {
      const w = world()
      const pushes = hook(w, { defer })
      const { head, repair } = await stoppedAfterPush(w)
      // A second stop keeps the saved answer for the run after it.
      expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('a check failed')
      repair()
      await opens(w, head)
      expect(pushes.pushes()).toEqual([head])
      const body = w.programCwds.body as string
      expect(body.includes(requiredCiLine)).toBe(defer)
      expect(body.includes('Test Plan: unit-tests-only')).toBe(!defer)
    })
  }

  /** Rewrites the record to the form that held one commit as sent and one flag for its arrival. */
  function asSentAndFlag(w: World): void {
    const { arrivedHead: _arrived, finishedPush: _finished, ...record } = readRecord(w)
    writeFileSync(recordFile(w), JSON.stringify({ ...record, pushed: true }))
  }

  it('pushes again when no answer of a finished push is saved', async () => {
    const w = world()
    const { head, repair } = await stoppedAfterPush(w)
    asSentAndFlag(w)
    const calls: string[] = []
    const install = w.deps.install
    w.deps.install = (checkout) => {
      calls.push(checkout)
      return install(checkout)
    }
    const pushes = hook(w)
    repair()
    // Git hands the hook an empty list for a commit the host holds, which this hook refuses: proof of a second push.
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('pushing')
    expect(pushes.pushes()).toEqual(['empty'])
    expect(calls).toHaveLength(1)
    expect(onHost(w)).toBe(head)
  })

  it('reads a record that holds one commit and one flag, and goes on with a later commit', async () => {
    const w = world()
    const pushes = hook(w)
    const { head: first, repair } = await stoppedAfterPush(w)
    asSentAndFlag(w)
    const head = commitOnBranch(w, 'docs/fix.md', 'fixed\n')
    pushes.refuse(true)
    repair()
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('pushing')
    expect(readRecord(w)).toMatchObject({ arrivedHead: first, shippedHead: head })
    pushes.refuse(false)
    await opens(w, head)
  })

  it('goes on after the push of a later commit was refused', async () => {
    const w = world()
    const pushes = hook(w, { defer: true })
    const { head: first, repair } = await stoppedAfterPush(w)
    const head = commitOnBranch(w, 'docs/fix.md', 'fixed\n')
    pushes.refuse(true)
    repair()
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('pushing')
    expect(onHost(w)).toBe(first)
    pushes.refuse(false)
    await opens(w, head)
    expect(pushes.pushes()).toEqual([first, head, head])
    expect(w.programCwds.body).toContain(requiredCiLine)
  })

  it('goes on after the answer of a later push was lost', async () => {
    const w = world()
    const pushes = hook(w)
    const { repair } = await stoppedAfterPush(w)
    const head = commitOnBranch(w, 'docs/fix.md', 'fixed\n')
    pushes.lose(true)
    repair()
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('pushing')
    expect(onHost(w)).toBe(head)
    pushes.lose(false)
    // No finished push of this commit left an answer, so it is pushed again, and this hook refuses the empty list.
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('pushing')
    expect(readRecord(w)).toMatchObject({ arrivedHead: head })
    rmSync(join(git(w.main, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks', 'pre-push'))
    await opens(w, head)
  })

  it('refuses a commit on the task branch that this ship never sent, and pushes nothing', async () => {
    const w = world()
    const pushes = hook(w)
    const { repair } = await stoppedAfterPush(w)
    commitOnBranch(w, 'docs/fix.md', 'fixed\n')
    const foreign = git(w.remote, 'rev-parse', 'refs/heads/main')
    git(w.remote, 'update-ref', `refs/heads/${TASK_BRANCH}`, foreign)
    repair()
    const calls = w.calls.length
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.message).toContain('this ship did not record')
    expect(w.calls.slice(calls)).toEqual([])
    expect(pushes.pushes()).toHaveLength(1)
    expect(onHost(w)).toBe(foreign)
  })

  it('names the failed check the real report program found', async () => {
    const w = world()
    // The program's checks ask the forge about the Issue: a `gh` of the test's own answers, never the real one.
    const bin = join(dirname(w.remote), 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "no forge in this test" >&2\nexit 1\n', { mode: 0o755 })
    const runProgram = w.deps.runProgram
    w.deps.runProgram = (name, args, cwd) => {
      if (name !== 'pr-report') return runProgram(name, args, cwd)
      const file = args[1] as string
      writeFileSync(file, `${readFileSync(file, 'utf8')}\nCloses the gap that 4711 left.\n`)
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VINAYA_')))
      const ran = spawnSync('bun', [programFile(name), ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...env, HOME: dirname(w.remote), PATH: `${bin}:${process.env.PATH}` }
      })
      return { status: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr }
    }
    await runVibeShip({ agent: 'claude' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('refused')
    expect(result.message).toContain('filling the evidence failed')
    // The added line makes the Scope section two paragraphs, which this body check refuses.
    expect(result.message).toContain('check failed: pr-report-density')
    expect(result.message).toContain('"## Scope" holds 2 paragraphs')
  }, 60_000)
})

describe('closing lines name the declared check', () => {
  const head = 'c'.repeat(40)
  const policy = { workflow: READY_TESTS_WORKFLOW, check: READY_TESTS_CHECK }
  const lines = async (check: { status: string; conclusion: string | null } | null) => {
    const base = { required: false, stepCount: 1, startedAt: '2026-01-01T00:00:00Z', checkSuiteId: 500 }
    const lint = { ...base, name: 'lint', required: true, checkSuiteId: 1, status: 'COMPLETED', conclusion: 'SUCCESS' }
    const state = await readRequiredChecks({ owner: 'acme', repo: 'widgets' }, 7, head, {
      requiredCheck: () => policy,
      branchChecks: () => ({ names: [] }),
      checks: () => ({
        head,
        runs: check ? [lint, { ...base, name: policy.check, ...check }] : [lint],
        statuses: []
      }),
      workflowRuns: () => [
        {
          id: 1,
          name: 'CI',
          path: policy.workflow,
          workflow_id: 1,
          check_suite_id: 500,
          status: 'completed',
          conclusion: 'success',
          created_at: '2026-01-01T00:00:00Z',
          run_started_at: '2026-01-01T00:00:00Z'
        }
      ]
    })
    return requiredChecksMessage(head, state)
  }
  const cases: [string, { status: string; conclusion: string | null } | null][] = [
    ['missing', null],
    ['running', { status: 'IN_PROGRESS', conclusion: null }],
    ['skipped', { status: 'COMPLETED', conclusion: 'SKIPPED' }]
  ]
  for (const [found, check] of cases) {
    it(`does not say green while it is ${found}`, async () => {
      const message = await lines(check)
      expect(message).not.toContain(': green')
      expect(message).toContain(`${policy.check} is ${found}`)
    })
  }

  it('says green once it succeeded', async () => {
    expect(await lines({ status: 'COMPLETED', conclusion: 'SUCCESS' })).toContain(': green')
  })
})

describe('closing lines with nothing required by the code host', () => {
  const head = 'c'.repeat(40)
  const policy = { workflow: READY_TESTS_WORKFLOW, check: READY_TESTS_CHECK }
  const ADVISORY = '.github/workflows/extra.yml'
  type Run = MergeCheckRun
  type Status = MergeCommitStatus
  const check = (name: string, conclusion: string | null = 'SUCCESS', extra: Partial<Run> = {}): Run => ({
    name,
    required: false,
    status: conclusion === null ? 'IN_PROGRESS' : 'COMPLETED',
    conclusion,
    stepCount: 1,
    checkSuiteId: 1,
    startedAt: '2026-01-01T00:00:00Z',
    ...extra
  })
  const status = (context: string, state: string): Status => ({ context, required: false, state })
  const workflow = (id: number, name: string, conclusion: string | null, extra: Partial<RestWorkflowRun> = {}) =>
    ({
      id,
      name,
      path: `.github/workflows/${name}.yml`,
      workflow_id: id,
      check_suite_id: id,
      status: conclusion === null ? 'in_progress' : 'completed',
      conclusion,
      created_at: '2026-01-01T00:00:00Z',
      run_started_at: '2026-01-01T00:00:00Z',
      ...extra
    }) as RestWorkflowRun

  async function read(input: {
    runs?: Run[]
    statuses?: Status[]
    workflowRuns?: RestWorkflowRun[] | null
    configured?: boolean
    advisory?: string[]
  }): Promise<{ state: Awaited<ReturnType<typeof readRequiredChecks>>; message: string }> {
    const state = await readRequiredChecks({ owner: 'acme', repo: 'widgets' }, 7, head, {
      requiredCheck: () => (input.configured ? policy : null),
      branchChecks: () => ({ names: [] }),
      checks: () => ({ head, runs: input.runs ?? [], statuses: input.statuses ?? [] }),
      workflowRuns: () => (input.workflowRuns === undefined ? [] : input.workflowRuns),
      advisoryWorkflows: () => input.advisory ?? []
    })
    return { state, message: requiredChecksMessage(head, state) }
  }

  const configuredRun = workflow(500, 'ready', 'success', { path: policy.workflow })
  const configuredCheck = check(policy.check, 'SUCCESS', { checkSuiteId: 500 })

  it('is green once every reported check and status passed', async () => {
    const { message } = await read({
      runs: [check('lint'), check('docs', 'SKIPPED')],
      statuses: [status('ci/external', 'SUCCESS')],
      workflowRuns: [workflow(1, 'ci', 'success')]
    })
    expect(message).toBe(`Checks on ${head}: green. Every reported check passed.`)
  })

  it('is red with the name of a failed check while another still runs', async () => {
    const { message } = await read({ runs: [check('lint', 'FAILURE'), check('tests', null)] })
    expect(message).toStartWith(`Checks on ${head}: red (lint failed).`)
    expect(message).not.toContain('required')
  })

  it('is red with the name of a failed status while another still runs', async () => {
    const { state } = await read({ statuses: [status('ci/external', 'FAILURE'), status('ci/slow', 'PENDING')] })
    expect(state).toMatchObject({ state: 'red', failed: ['ci/external'] })
  })

  it('runs while a check has not finished, also a queued rerun with no start time', async () => {
    expect((await read({ runs: [check('lint'), check('tests', null)] })).state.state).toBe('running')
    const rerun = check('lint', null, { status: 'QUEUED', checkSuiteId: 2, startedAt: null })
    expect((await read({ runs: [check('lint'), rerun] })).state.state).toBe('running')
  })

  it('runs while a status is pending', async () => {
    const { state } = await read({ runs: [check('lint')], statuses: [status('ci/external', 'PENDING')] })
    expect(state.state).toBe('running')
  })

  it('runs while a workflow run with no check run yet is in progress', async () => {
    const { state } = await read({ runs: [check('lint')], workflowRuns: [workflow(2, 'late', null)] })
    expect(state.state).toBe('running')
  })

  it('is red naming a workflow run that failed at startup with no check run', async () => {
    const { state } = await read({
      runs: [check('lint')],
      workflowRuns: [workflow(1, 'ci', 'success'), workflow(2, 'broken', 'startup_failure')]
    })
    expect(state).toMatchObject({ state: 'red', failed: ['broken'] })
  })

  it('names a failed workflow run by its failed check alone', async () => {
    const { state } = await read({ runs: [check('lint', 'FAILURE')], workflowRuns: [workflow(1, 'ci', 'failure')] })
    expect(state).toMatchObject({ state: 'red', failed: ['lint'] })
  })

  it('judges the other checks beside a configured check that succeeded', async () => {
    const workflowRuns = [configuredRun]
    const passed = await read({ configured: true, runs: [configuredCheck, check('lint')], workflowRuns })
    expect(passed.message).toBe(`Required checks on ${head}: green. Every required check passed.`)
    const failed = await read({ configured: true, runs: [configuredCheck, check('lint', 'FAILURE')], workflowRuns })
    expect(failed.state).toEqual({ state: 'red', failed: ['lint'] })
  })

  it('keeps the not-passed judgement of a configured check that is missing', async () => {
    const { message } = await read({ configured: true, runs: [check('lint')] })
    expect(message).toStartWith(`Required checks on ${head}: not passed (${policy.check} is missing).`)
  })

  it('says that no check has reported yet when nothing is reported', async () => {
    const { message } = await read({})
    expect(message).toStartWith(`Checks on ${head}: no check has reported yet.`)
    expect(message).not.toContain('running')
  })

  it('stays green beside an unfinished advisory workflow, and red once it failed', async () => {
    const advisory = workflow(9, 'extra', null, { path: ADVISORY })
    const base = { advisory: [ADVISORY], runs: [check('lint'), check('mac', null, { checkSuiteId: 9 })] }
    expect((await read({ ...base, workflowRuns: [advisory] })).state.state).toBe('green')
    const ended = await read({
      advisory: [ADVISORY],
      runs: [check('lint')],
      workflowRuns: [workflow(9, 'extra', 'failure', { path: ADVISORY })]
    })
    expect(ended.state).toMatchObject({ state: 'red', failed: ['extra'] })
  })

  it('says the workflow runs could not be read', async () => {
    const { message } = await read({ runs: [check('lint')], workflowRuns: null })
    expect(message).toStartWith(`Checks on ${head}: could not be read (the workflow runs`)
  })

  it('with one check required, so not nothing required, ignores a failed optional one', async () => {
    const { message } = await read({
      runs: [check('lint', 'SUCCESS', { required: true }), check('extra', 'FAILURE')],
      workflowRuns: [workflow(2, 'late', null)]
    })
    expect(message).toBe(`Required checks on ${head}: green. Every required check passed.`)
  })
})

describe('the For line of a shipped pull request', () => {
  const TEMPLATE_BRIEF = [
    '**For:** [model] (coding-agent CLI on a dev machine, dispatched locally, unattended)',
    '**Project:** vinaya',
    '**Tier:** 1',
    ''
  ].join('\n')
  const SESSION = '0f8e6a52-1c3b-4d7e-9a10-5b2c4d6e8f90'
  const UNKNOWN = 'Claude Code, model not known, together with a person'

  const entry = (model: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ type: 'assistant', sessionId: SESSION, isSidechain: false, message: { model }, ...extra })

  function writeSession(configDir: string, id: string, lines: readonly string[]): void {
    const dir = join(configDir, 'projects', '-some-project')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${id}.jsonl`), `${lines.join('\n')}\n`)
  }

  /** Ships a branch drafted with `agent` and returns the `For` line of the file `pr create` was given. */
  async function shippedForLine(
    env: NodeJS.ProcessEnv,
    agent: 'claude' | 'codex' = 'claude',
    forgetAgent = false
  ): Promise<string> {
    const w = world({ brief: TEMPLATE_BRIEF })
    await runVibeShip({ agent }, w.deps)
    if (forgetAgent) {
      const file = join(w.runtime, 'vibe-ship', `${vibeDraftName('feature/shine')}.json`)
      const record = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      delete record.agent
      writeFileSync(file, JSON.stringify(record))
    }
    const result = await runVibeShip({ approve: FINGERPRINT }, { ...w.deps, env })
    expect(result.kind, result.message).toBe('opened')
    const body = w.programCwds.created as string
    expect(body).not.toContain('[model]')
    expect(body).not.toContain('unattended')
    expect(checkBareDigits(body).violations).toEqual([])
    return /^\*\*For:\*\* (.*)$/m.exec(body)?.[1] ?? ''
  }

  it('names every main-conversation model of the running session, and no other', async () => {
    const config = tempDir('vinaya-claude-config-')
    writeSession(config, SESSION, [
      JSON.stringify({ type: 'user', sessionId: SESSION, isSidechain: false, message: { model: 'claude-user-1' } }),
      entry('claude-opus-5-5'),
      'not json',
      'null',
      entry('claude-haiku-5-5', { isSidechain: true }),
      entry('<synthetic>'),
      entry('claude-opus-5-5'),
      entry('claude-sonnet-5-5')
    ])
    writeSession(config, 'another-session', [entry('claude-fable-5-2')])
    expect(await shippedForLine({ CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CONFIG_DIR: config })).toBe(
      'Claude Code running `claude-opus-5-5`, `claude-sonnet-5-5`, together with a person'
    )
  })

  it('finds the record under .claude in the home folder when no configuration folder is set', async () => {
    const home = tempDir('vinaya-home-')
    writeSession(join(home, '.claude'), SESSION, [entry('claude-opus-5-5')])
    expect(await shippedForLine({ CLAUDE_CODE_SESSION_ID: SESSION, HOME: home })).toBe(
      'Claude Code running `claude-opus-5-5`, together with a person'
    )
  })

  const unknownCases: [string, (configDir: string) => NodeJS.ProcessEnv][] = [
    [
      'no session id',
      (config) => {
        writeSession(config, SESSION, [entry('claude-opus-5-5')])
        return {}
      }
    ],
    [
      'only the record of another session',
      (config) => {
        writeSession(config, 'another-session', [entry('claude-fable-5-2')])
        return { CLAUDE_CODE_SESSION_ID: SESSION }
      }
    ],
    [
      'a record naming no main-conversation model',
      (config) => {
        writeSession(config, SESSION, [entry('<synthetic>'), entry('claude-haiku-5-5', { isSidechain: true })])
        return { CLAUDE_CODE_SESSION_ID: SESSION }
      }
    ],
    [
      'an unreadable record',
      (config) => {
        mkdirSync(join(config, 'projects', '-some-project', `${SESSION}.jsonl`), { recursive: true })
        return { CLAUDE_CODE_SESSION_ID: SESSION }
      }
    ]
  ]
  for (const [name, arrange] of unknownCases) {
    it(`says the model is not known with ${name}`, async () => {
      const config = tempDir('vinaya-claude-config-')
      const env = arrange(config)
      expect(await shippedForLine({ ...env, CLAUDE_CONFIG_DIR: config })).toBe(UNKNOWN)
    })
  }

  it('reads no record for a session id that is not a plain id', async () => {
    const config = tempDir('vinaya-claude-config-')
    writeSession(config, 'planted', [entry('claude-opus-5-5')])
    const id = '../-some-project/planted'
    expect(await shippedForLine({ CLAUDE_CODE_SESSION_ID: id, CLAUDE_CONFIG_DIR: config })).toBe(UNKNOWN)
  })

  it('names the model a Codex session record of the branch holds, from another worktree of it too', async () => {
    const home = tempDir('vinaya-codex-home-')
    const w = world({ brief: TEMPLATE_BRIEF })
    const day = join(home, 'sessions', '2026', '01', '01')
    mkdirSync(day, { recursive: true })
    const timestamp = new Date().toISOString()
    writeFileSync(
      join(day, 'rollout-a.jsonl'),
      [
        { type: 'session_meta', timestamp, payload: { cwd: realpathSync(w.main), git: { branch: 'feature/shine' } } },
        { type: 'turn_context', timestamp, payload: { turn_id: 't1', model: 'gpt-test' } }
      ]
        .map((line) => JSON.stringify(line))
        .join('\n')
    )
    // The Planner's own session, on the same branch: never named as the person's.
    const dispatch = w.deps.dispatch
    w.deps.dispatch = (role, agent, prompt, options) => {
      const at = new Date().toISOString()
      writeFileSync(
        join(day, 'rollout-planner.jsonl'),
        [
          {
            type: 'session_meta',
            timestamp: at,
            payload: { cwd: realpathSync(w.work), git: { branch: 'feature/shine' } }
          },
          { type: 'turn_context', timestamp: at, payload: { turn_id: 'p1', model: 'gpt-planner' } }
        ]
          .map((line) => JSON.stringify(line))
          .join('\n')
      )
      return dispatch(role, agent, prompt, options)
    }
    await runVibeShip({ agent: 'codex' }, w.deps)
    const result = await runVibeShip({ approve: FINGERPRINT }, { ...w.deps, env: { CODEX_HOME: home } })
    expect(result.kind, result.message).toBe('opened')
    expect(w.programCwds.created).toContain('Codex running `gpt-test`')
    expect(w.programCwds.created).not.toContain('gpt-planner')
  })

  it('never names a Claude model for Codex, and no model for a ship record with no agent', async () => {
    const config = tempDir('vinaya-claude-config-')
    writeSession(config, SESSION, [entry('claude-opus-5-5')])
    const env = { CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CONFIG_DIR: config }
    expect(await shippedForLine(env, 'codex')).toBe('Codex, model not known, together with a person')
    expect(await shippedForLine(env, 'claude', true)).toBe('a coding agent, model not known, together with a person')
  })
})

/** Gives the world the files `vinaya init` writes, on the default branch, with the branch to ship on top of them. */
function adoptInit(w: World): void {
  const ops = buildInitOps({
    owner: 'acme',
    repo: 'app',
    hookDir: '.husky',
    selfHost: null,
    ciSetup: null,
    agents: new Set()
  })
  git(w.main, 'checkout', '--', 'README.md')
  git(w.main, 'switch', 'main')
  git(w.main, 'pull', '--ff-only', 'origin', 'main')
  for (const op of ops) {
    if (op.kind !== 'create-file' && op.kind !== 'managed-block') continue
    mkdirSync(dirname(join(w.main, op.path)), { recursive: true })
    writeFileSync(join(w.main, op.path), op.kind === 'create-file' ? op.content : `${op.body}\n`)
  }
  git(w.main, 'add', '.')
  git(w.main, 'commit', '-m', 'adopt')
  git(w.main, 'push', 'origin', 'main')
  git(w.work, 'fetch', 'origin')
  git(w.work, 'rebase', 'origin/main')
}

/** The blocking findings of the real whole-draft check on the draft the ship stored, run from the branch to ship. */
async function wholeDraftBlocking(w: World): Promise<string[]> {
  const bin = tempDir('vinaya-vibe-ship-gh-')
  const config = Buffer.from(JSON.stringify({ principals: ['principal-login'] })).toString('base64')
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh\nif [ "$1" = "api" ] && [ "\${2#*contents/vinaya.config.json}" != "$2" ]; then echo '${config}'; exit 0; fi\nexit 1\n`,
    { mode: 0o755 }
  )
  const before = process.cwd()
  const saved = { repo: process.env.VINAYA_REPO, github: process.env.GITHUB_REPOSITORY, path: process.env.PATH }
  try {
    process.env.PATH = `${bin}:${saved.path ?? ''}`
    process.env.VINAYA_REPO = 'test-owner/test-repo'
    process.env.GITHUB_REPOSITORY = 'test-owner/test-repo'
    process.chdir(w.work)
    const { checkDraft } = await import('@harness/workflow/tools/plan-draft/check.js')
    const draft = w.drafts.get(vibeDraftName('feature/shine'))?.draft as PlanDraft
    const report = await checkDraft(draft, {
      milestoneSource: null,
      readLabel: (name) => name === 'vinaya/vibe',
      gate: { runIssueChecks: async () => [] },
      readPeers: () => ({ ok: true, value: { peers: [], capHit: false } })
    })
    return [...report.tasks.flatMap((t) => t.findings), ...report.cross, ...report.coverage]
      .filter((e) => e.severity !== 'warning')
      .map((e) => `${e.check}: ${e.message}`)
  } finally {
    process.chdir(before)
    process.env.PATH = saved.path
    if (saved.repo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = saved.repo
    if (saved.github === undefined) delete process.env.GITHUB_REPOSITORY
    else process.env.GITHUB_REPOSITORY = saved.github
  }
}

/** A world read by the real registry reader, on a repository the code host names `repository`. */
function unregistered(repository: string | undefined = 'acme/My.App_2'): World {
  const w = world({ brief: BRIEF.replace('**Project:** vinaya', '**Project:** my-app-2') })
  w.deps.projects = readRegisteredProjects
  w.deps.readRepository = () => repository
  return w
}

function writeRegistry(cwd: string, rows: readonly string[]): void {
  mkdirSync(join(cwd, '.vinaya'), { recursive: true })
  writeFileSync(
    join(cwd, '.vinaya', 'projects.md'),
    ['## Registry', '', '| Project | Path | Specs | State |', '| --- | --- | --- | --- |', ...rows, ''].join('\n')
  )
}

const storedBody = (w: World) => w.drafts.get(vibeDraftName('feature/shine'))?.draft.tasks[0]?.body ?? ''

describe('vibe ship in a repository without a registered project', () => {
  it('drafts the files init writes under the repository name, passes the whole-draft check and keeps the name', async () => {
    const w = unregistered()
    adoptInit(w)
    expect(existsSync(join(w.work, '.vinaya', 'projects.md'))).toBe(false)
    const first = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(first.kind, first.message).toBe('stopped')
    expect(storedBody(w)).toContain('**Project:** my-app-2\n')
    expect(await wholeDraftBlocking(w)).toEqual([])
    const approved = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(approved.kind, approved.message).toBe('opened')
    expect(w.issues.get(ISSUE)?.body).toContain('**Project:** my-app-2\n')
    commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    const again = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(again.kind, again.message).toBe('updated')
    expect(w.issues.get(ISSUE)?.body).toContain('**Project:** my-app-2\n')
  })

  it('takes the repository name when the registry file holds no project row', async () => {
    const w = unregistered()
    writeRegistry(w.work, [])
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('stopped')
    expect(storedBody(w)).toContain('**Project:** my-app-2\n')
  })

  for (const [name, repository] of [
    ['cannot be read', undefined],
    ['holds no letter or digit', 'acme/._']
  ] as const) {
    it(`refuses before any Planner when the repository name ${name}`, async () => {
      const w = unregistered()
      w.deps.readRepository = () => repository
      const result = await runVibeShip({ agent: 'claude' }, w.deps)
      expect(result.kind).toBe('refused')
      expect(result.message).toContain('name could not be read')
      expect(w.calls).toEqual([])
      expect(w.toolsCalled).toEqual([])
    })
  }

  for (const [name, command, carriesSource] of [
    ['an adopter', 'vinaya init product <name> --path <folder>', false],
    ['the CLI source repository', 'bun apps/cli/src/index.ts init product <name> --path <folder>', true]
  ] as const) {
    it(`in ${name}, refuses paths no registered project owns before any Planner, naming them and the command`, async () => {
      const w = unregistered()
      commitRegistry(w.work, ['| other | `tools` | `specs` | none |'])
      if (carriesSource) {
        writeFileSync(join(w.work, 'package.json'), JSON.stringify({ workspaces: ['apps/cli'] }))
        writeFileSync(join(w.work, 'apps', 'cli', 'package.json'), JSON.stringify({ name: '@attalabs/vinaya' }))
        mkdirSync(join(w.work, 'apps', 'cli', 'src'))
        writeFileSync(join(w.work, 'apps', 'cli', 'src', 'index.ts'), '')
      }
      let reads = 0
      w.deps.readRepository = () => {
        reads++
        return 'acme/app'
      }
      const result = await runVibeShip({ agent: 'claude' }, w.deps)
      expect(result.kind).toBe('refused')
      expect(result.message).toContain('`NOTES.md`, `apps/cli/glow.ts`, `src/feature.ts`')
      expect(result.message).toContain(`with \`${command}\` and commit it`)
      expect(reads).toBe(0)
      expect(w.calls).toEqual([])
      expect(w.toolsCalled).toEqual([])
      expect(w.drafts.size).toBe(0)
    })
  }

  it('writes a name holding a digit in backticks in the pull request, on the first ship and a later one', async () => {
    const w = unregistered()
    const texts: string[] = []
    await shipFirst(w, 'claude')
    texts.push(w.programCwds.body as string)
    commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    const again = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(again.kind, again.message).toBe('updated')
    texts.push(w.pull?.body ?? '')
    for (const text of texts) {
      expect(text).toContain('**Project:** `my-app-2`\n')
      expect(checkBareDigits(text).violations).toEqual([])
      expect(projectFieldFromBody(text).names).toEqual(['my-app-2'])
    }
    expect(w.issues.get(ISSUE)?.body).toContain('**Project:** my-app-2\n')
  })
})

const ROOT_PROJECT = '| repository | `.` | `specs` | none |'
const APPS_PROJECT = '| apps | `apps` | `specs` | none |'
const CLI_PROJECT = '| cli | `apps/cli` | `specs` | none |'
const TOOL_PROJECT = '| tool | `apps/tool` | `specs` | none |'

function commitRegistry(cwd: string, rows: readonly string[]): void {
  writeRegistry(cwd, rows)
  git(cwd, 'add', '.vinaya/projects.md')
  git(cwd, 'commit', '-m', 'register projects')
}

function registryWorld(branchRows: readonly string[], defaultRows: readonly string[]): World {
  const w = unregistered('acme/repository')
  const upstream = join(dirname(w.remote), 'upstream')
  if (branchRows.length) commitRegistry(w.work, branchRows)
  if (defaultRows.length) {
    commitRegistry(upstream, defaultRows)
    git(upstream, 'push', 'origin', 'main')
  }
  const runProgram = w.deps.runProgram
  w.deps.runProgram = (name, args, cwd) => {
    if (name === 'task-brief') {
      const body = args.includes('--body-file')
        ? readFileSync(args[args.indexOf('--body-file') + 1] as string, 'utf8')
        : (w.issues.get(ISSUE)?.body ?? '')
      const names = readProjectPaths(cwd).map((row) => row.name)
      const checked = checkProjectsRegistered(body, [], names)
      if (checked.status !== 'pass') return { status: 1, stdout: '', stderr: checked.errors.join('\n') }
    }
    const result = runProgram(name, args, cwd)
    if (name !== 'task-brief' || args.includes('--body-file')) return result
    const projects = projectFieldFromBody(w.issues.get(ISSUE)?.body ?? '').names.join(', ')
    return { ...result, stdout: result.stdout.replace(/^\*\*Project:\*\* .*$/m, `**Project:** ${projects}`) }
  }
  return w
}

function expectProjectsInBoth(w: World, body: string, expected: string[]): void {
  expect(projectFieldFromBody(body).names).toEqual(expected)
  for (const cwd of [w.work, join(dirname(w.remote), 'upstream')]) {
    const names = readProjectPaths(cwd).map((row) => row.name)
    expect(checkProjectsRegistered(body, [], names).status).toBe('pass')
    if (names.length) expect(checkProjectsRegistered('**Project:** unknown', [], names).status).toBe('fail')
  }
}

describe('vibe ship names only projects both registries hold', () => {
  it('reads linked registries from both selected commits', async () => {
    const w = registryWorld([CLI_PROJECT], [CLI_PROJECT])
    const upstream = join(dirname(w.remote), 'upstream')
    for (const cwd of [w.work, upstream]) {
      renameSync(join(cwd, '.vinaya/projects.md'), join(cwd, 'project-registry.md'))
      symlinkSync('../project-registry.md', join(cwd, '.vinaya/projects.md'))
      git(cwd, 'add', '.vinaya/projects.md', 'project-registry.md')
      git(cwd, 'commit', '-m', 'link the project registry')
    }
    git(upstream, 'push', 'origin', 'main')
    await shipFirst(w, 'claude')
    expectProjectsInBoth(w, storedBody(w), ['cli'])
    expectProjectsInBoth(w, w.issues.get(ISSUE)?.body ?? '', ['cli'])
    expectProjectsInBoth(w, w.pull?.body ?? '', ['cli'])
  })

  for (const [change, branchRows, defaultRows, expected] of [
    ['renaming a project and its folder', [TOOL_PROJECT], [CLI_PROJECT], ['apps', 'repository']],
    ['adding a project for a new folder', [CLI_PROJECT, TOOL_PROJECT], [CLI_PROJECT], ['apps', 'cli', 'repository']],
    [
      'moving a project without renaming it',
      [TOOL_PROJECT.replace('| tool |', '| cli |')],
      [CLI_PROJECT],
      ['apps', 'repository']
    ]
  ] as const) {
    it(`uses shared ownership when ${change}`, async () => {
      const w = registryWorld([ROOT_PROJECT, APPS_PROJECT, ...branchRows], [ROOT_PROJECT, APPS_PROJECT, ...defaultRows])
      if (change === 'adding a project for a new folder') {
        commitOnBranch(w, 'apps/tool/glow.ts', 'export const glow = true\n')
      } else {
        git(w.work, 'mv', 'apps/cli', 'apps/tool')
        git(w.work, 'commit', '-m', 'move project folder')
      }
      const projects = [...expected]
      await shipFirst(w, 'claude')
      expectProjectsInBoth(w, storedBody(w), projects)
      expectProjectsInBoth(w, w.issues.get(ISSUE)?.body ?? '', projects)
      expectProjectsInBoth(w, w.pull?.body ?? '', projects)
      commitOnBranch(w, 'apps/tool/update.ts', 'export const update = true\n')
      const updated = await runVibeShip({ agent: 'claude' }, w.deps)
      expect(updated.kind, updated.message).toBe('updated')
      expectProjectsInBoth(w, w.issues.get(ISSUE)?.body ?? '', projects)
      expectProjectsInBoth(w, w.pull?.body ?? '', projects)
    })
  }

  for (const [side, branchRows, defaultRows, expected] of [
    ['only on the branch', [CLI_PROJECT], [], 'cli'],
    ['only on the default branch', [], [CLI_PROJECT], 'cli'],
    ['on neither side', [], [], 'repository']
  ] as const) {
    it(`uses the project rows ${side} when available`, async () => {
      const w = registryWorld(branchRows, defaultRows)
      await shipFirst(w, 'claude')
      expectProjectsInBoth(w, storedBody(w), [expected])
      expectProjectsInBoth(w, w.pull?.body ?? '', [expected])
    })
  }

  it('refuses paths owned only by a new branch registration before planning or publishing', async () => {
    const other = '| other | `elsewhere` | `specs` | none |'
    const w = registryWorld([other, CLI_PROJECT], [other])
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('`.vinaya/projects.md`, `NOTES.md`, `apps/cli/glow.ts`, `src/feature.ts`')
    expect(result.message).toContain('`cli`')
    expect(result.message).toContain('default branch first')
    expect(result.message).toContain('vinaya init product <name> --path <folder>')
    expect(w.calls).toEqual([])
    expect(w.toolsCalled).toEqual([])
    expect(w.issues.size).toBe(0)
    expect(w.pull).toBeNull()
  })

  it('refuses disjoint nonempty registries without falling back to the repository name', async () => {
    const w = registryWorld([CLI_PROJECT], [TOOL_PROJECT])
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind).toBe('refused')
    expect(w.calls).toEqual([])
    expect(w.toolsCalled).toEqual([])
  })

  it('requires a fresh draft if the default branch changes project ownership before approval', async () => {
    const rows = [ROOT_PROJECT, CLI_PROJECT]
    const w = registryWorld(rows, rows)
    expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('stopped')
    const upstream = join(dirname(w.remote), 'upstream')
    commitRegistry(upstream, [ROOT_PROJECT])
    git(upstream, 'push', 'origin', 'main')
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('draft it again')
    expect(w.issues.size).toBe(0)
    expect(w.pull).toBeNull()
  })

  it('refreshes project ownership before retrying a failed first freeze', async () => {
    const rows = [ROOT_PROJECT, CLI_PROJECT]
    const w = registryWorld(rows, rows)
    const runProgram = w.deps.runProgram
    let stopFreeze = true
    w.deps.runProgram = (name, args, cwd) =>
      name === 'task-brief' && stopFreeze
        ? { status: 1, stdout: '', stderr: 'first freeze unavailable' }
        : runProgram(name, args, cwd)
    expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('stopped')
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('first freeze unavailable')
    const original = w.issues.get(ISSUE)?.body ?? ''
    const upstream = join(dirname(w.remote), 'upstream')
    commitRegistry(upstream, [ROOT_PROJECT])
    git(upstream, 'push', 'origin', 'main')

    // The correction itself can survive a second failure of the brief program.
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('first freeze unavailable')
    const corrected = w.issues.get(ISSUE)?.body ?? ''
    expect(corrected).toBe(original.replace('**Project:** cli, repository', '**Project:** repository'))
    const issueText = { title: w.issues.get(ISSUE)?.title ?? '', labels: ['vinaya/vibe'] }
    expect(issueJudgedPartsHash({ ...issueText, body: corrected })).toBe(
      issueJudgedPartsHash({ ...issueText, body: original })
    )
    stopFreeze = false
    const opened = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(opened.kind, opened.message).toBe('opened')
    expectProjectsInBoth(w, w.pull?.body ?? '', ['repository'])
    expect(w.toolsCalled.filter((tool) => tool === 'task_issue_edit')).toHaveLength(1)
    expect(w.calls.filter((c) => c.startsWith('publish '))).toHaveLength(1)
  })

  it('refreshes the live Project declaration and preserves a fenced example on retry', async () => {
    const rows = [ROOT_PROJECT, CLI_PROJECT]
    const w = registryWorld(rows, rows)
    const install = w.deps.install
    w.deps.install = () => ({ status: 1, stdout: '', stderr: 'install refused' })
    expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('stopped')
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('install refused')
    const issue = w.issues.get(ISSUE)!
    const example = '~~~markdown\r\n**Project:** example\r\n~~~\r\n\r\n'
    const original = issue.body
      .replace('**Project:** cli, repository', 'Project:\ncli, repository')
      .replace(/\n/g, '\r\n')
    issue.body = example + original
    const upstream = join(dirname(w.remote), 'upstream')
    commitRegistry(upstream, [ROOT_PROJECT, TOOL_PROJECT.replace('| tool |', '| cli |')])
    git(upstream, 'push', 'origin', 'main')

    w.deps.install = install
    const opened = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(opened.kind, opened.message).toBe('opened')
    const current = w.issues.get(ISSUE)?.body ?? ''
    expect(current).toBe(example + original.replace('Project:\r\ncli, repository', '**Project:** repository'))
    expectProjectsInBoth(w, current, ['repository'])
    expectProjectsInBoth(w, w.pull?.body ?? '', ['repository'])
  })

  it('retries an Issue update when the default registry moves during selection', async () => {
    const rows = [ROOT_PROJECT, CLI_PROJECT]
    const w = registryWorld(rows, rows)
    await shipFirst(w, 'claude')
    const original = w.issues.get(ISSUE)?.body
    const pushed = git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)
    const head = commitOnBranch(w, 'apps/cli/update.ts', 'export const update = true\n')
    const upstream = join(dirname(w.remote), 'upstream')
    w.deps.projects = (cwd, commit) => {
      const projects = readRegisteredProjects(cwd, commit)
      if (commit !== head) {
        w.deps.projects = readRegisteredProjects
        commitRegistry(upstream, [ROOT_PROJECT, TOOL_PROJECT.replace('| tool |', '| cli |')])
        git(upstream, 'push', 'origin', 'main')
      }
      return projects
    }
    const refused = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(refused.kind, refused.message).toBe('refused')
    expect(refused.message).toContain('default branch changed')
    expect(w.issues.get(ISSUE)?.body).toBe(original)
    expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(pushed)

    const remoteDefault = w.deps.remoteDefault
    let reads = 0
    w.deps.remoteDefault = (cwd) => (++reads === 2 ? null : remoteDefault(cwd))
    const unreadable = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(unreadable.kind).toBe('refused')
    expect(unreadable.message).toContain('default branch could not be verified')
    expect(w.issues.get(ISSUE)?.body).toBe(original)
    expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(pushed)
    w.deps.remoteDefault = remoteDefault

    const updated = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(updated.kind, updated.message).toBe('updated')
    expectProjectsInBoth(w, w.issues.get(ISSUE)?.body ?? '', ['repository'])
    expectProjectsInBoth(w, w.pull?.body ?? '', ['repository'])
  })

  it('keeps going when an unrelated commit reaches the default branch mid-run', async () => {
    const rows = [ROOT_PROJECT, CLI_PROJECT]
    const w = registryWorld(rows, rows)
    const upstream = join(dirname(w.remote), 'upstream')
    let merges = 0
    const mergeUnrelated = () => {
      commitOnBranch({ ...w, work: upstream }, `unrelated-${++merges}.md`, 'unrelated\n')
      git(upstream, 'push', 'origin', 'main')
    }
    const { readActor, install, vibeCheck, runProgram } = w.deps
    const briefHeads: string[] = []
    w.deps.runProgram = (name, args, cwd) => {
      if (name === 'task-brief') briefHeads.push(git(cwd, 'rev-parse', 'HEAD'))
      return runProgram(name, args, cwd)
    }
    expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('stopped')
    // Before the Issue is published and its brief frozen, then again before the push.
    w.deps.readActor = () => {
      mergeUnrelated()
      return readActor()
    }
    w.deps.install = (checkout) => {
      mergeUnrelated()
      return install(checkout)
    }
    const opened = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(opened.kind, opened.message).toBe('opened')
    expect(briefHeads).toEqual([git(upstream, 'rev-parse', 'HEAD~1')])

    // Before the Issue update, then again before the push.
    const head = commitOnBranch(w, 'apps/cli/update.ts', 'export const update = true\n')
    w.deps.readActor = readActor
    w.deps.vibeCheck = (cwd) => {
      mergeUnrelated()
      return vibeCheck(cwd)
    }
    const updated = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(updated.kind, updated.message).toBe('updated')
    expect(briefHeads.at(-1)).toBe(git(upstream, 'rev-parse', 'HEAD~1'))
    expect(git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`)).toBe(head)
    expect(merges).toBeGreaterThanOrEqual(4)
  })

  for (const [change, defaultRows] of [
    ['drops the project', [ROOT_PROJECT]],
    ['moves the project under the same name', [ROOT_PROJECT, TOOL_PROJECT.replace('| tool |', '| cli |')]]
  ] as const) {
    it(`refreshes a same-head retry when the default branch ${change}`, async () => {
      const rows = [ROOT_PROJECT, CLI_PROJECT]
      const w = registryWorld(rows, rows)
      const install = w.deps.install
      w.deps.install = () => ({ status: 1, stdout: '', stderr: 'install refused' })
      expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('stopped')
      expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('install refused')
      const original = w.issues.get(ISSUE)?.body ?? ''
      expectProjectsInBoth(w, original, ['cli', 'repository'])
      const upstream = join(dirname(w.remote), 'upstream')
      commitRegistry(upstream, defaultRows)
      git(upstream, 'push', 'origin', 'main')

      const readIssue = w.deps.readIssue
      w.deps.readIssue = async () => null
      const unreadable = await runVibeShip({ approve: FINGERPRINT }, w.deps)
      expect(unreadable.kind).toBe('refused')
      expect(unreadable.message).toContain('the published Issue could not be read')
      w.deps.readIssue = readIssue
      const retry = await runVibeShip({ approve: FINGERPRINT }, w.deps)
      expect(retry.message).toContain('install refused')
      w.deps.install = install
      const opened = await runVibeShip({ approve: FINGERPRINT }, w.deps)
      expect(opened.kind, opened.message).toBe('opened')
      const current = w.issues.get(ISSUE)?.body ?? ''
      expect(current).toBe(original.replace('**Project:** cli, repository', '**Project:** repository'))
      expectProjectsInBoth(w, current, ['repository'])
      expectProjectsInBoth(w, w.pull?.body ?? '', ['repository'])
      expect(w.calls.filter((c) => c === `publish ${vibeDraftName('feature/shine')}`)).toHaveLength(1)
      expect(w.calls.filter((c) => c === 'program task-brief --issue --body-file')).toHaveLength(1)
    })
  }

  it('refuses a same-head retry that has lost every shared owner before attempting a push', async () => {
    const w = registryWorld([CLI_PROJECT], [CLI_PROJECT])
    const install = w.deps.install
    w.deps.install = () => ({ status: 1, stdout: '', stderr: 'install refused' })
    expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('stopped')
    expect((await runVibeShip({ approve: FINGERPRINT }, w.deps)).message).toContain('install refused')
    const upstream = join(dirname(w.remote), 'upstream')
    commitRegistry(upstream, [TOOL_PROJECT])
    git(upstream, 'push', 'origin', 'main')
    w.deps.install = install
    const before = w.calls.length
    const retry = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(retry.kind).toBe('refused')
    expect(retry.message).toContain('default branch first')
    expect(w.calls).toHaveLength(before)
    expect(w.pull).toBeNull()
  })

  it('keeps the shipped registry when an update has a dirty registry beside it', async () => {
    const rows = [ROOT_PROJECT, CLI_PROJECT]
    const w = registryWorld(rows, rows)
    await shipFirst(w, 'claude')
    commitOnBranch(w, 'apps/cli/update.ts', 'export const update = true\n')
    writeRegistry(w.work, [ROOT_PROJECT])
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('updated')
    expect(projectFieldFromBody(w.issues.get(ISSUE)?.body ?? '').names).toEqual(['cli', 'repository'])
    expect(projectFieldFromBody(w.pull?.body ?? '').names).toEqual(['cli', 'repository'])
  })

  it('reads the root registry from a checkout subdirectory', () => {
    const w = registryWorld([ROOT_PROJECT, CLI_PROJECT], [])
    const head = git(w.work, 'rev-parse', 'HEAD')
    expect(readRegisteredProjects(join(w.work, 'apps/cli'), head).map((row) => row.name)).toEqual(['repository', 'cli'])
  })
})

it('describes the finished diff, draft check and approval in the pull request Decisions', async () => {
  const w = world()
  await shipFirst(w, 'claude')
  const decisions = /^## Decisions\n\n([\s\S]*?)\n\n## Test plan/m.exec(w.pull?.body ?? '')?.[1]
  expect(decisions).toBe(
    'The branch was finished before the Issue was written. The Issue was drafted from the finished diff, checked as a whole and approved before this pull request opened.'
  )
})

describe('vibe ship on a pull request that conflicts with the default branch', () => {
  const SHIP = 'bun apps/cli/src/index.ts vibe ship --agent'
  const STATED = 'conflicts with the default branch `trunk`'

  /** A repository that carries the CLI, so its commands are named from source. Untracked: it is in no commit. */
  function carriesCli(w: World): void {
    mkdirSync(join(w.work, 'apps', 'cli', 'src'), { recursive: true })
    writeFileSync(join(w.work, 'package.json'), '{"workspaces":["apps/*"]}\n')
    writeFileSync(join(w.work, 'apps', 'cli', 'package.json'), '{"name":"@attalabs/vinaya"}\n')
    writeFileSync(join(w.work, 'apps', 'cli', 'src', 'index.ts'), '\n')
  }

  /** The code host's answer about the commit the task branch holds there. */
  function answers(w: World, over: Partial<ReturnType<VibeShipDeps['mergeReading']>> = {}) {
    return () => ({
      mergeable: 'CONFLICTING',
      head: git(w.remote, 'rev-parse', `refs/heads/${TASK_BRANCH}`),
      base: 'trunk',
      defaultBranch: 'trunk',
      ...over
    })
  }

  const scanAbsent = (w: World) => {
    w.deps.scanState = async (pr, branch, head) => {
      w.scanReads.push(`${pr} ${branch} ${head}`)
      return 'absent'
    }
  }

  /** Drafts, or updates, up to the point of the run that waits for the scan. */
  async function readyToShip(kind: 'first ship' | 'update') {
    const w = world()
    if (kind === 'first ship') await runVibeShip({ agent: 'claude' }, w.deps)
    else {
      await shipFirst(w, 'claude')
      commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
    }
    carriesCli(w)
    w.scanReads.length = 0
    w.sleeps.length = 0
    w.reviews.length = 0
    const run = () => runVibeShip(kind === 'first ship' ? { approve: FINGERPRINT } : { agent: 'claude' }, w.deps)
    return { w, run }
  }

  for (const kind of ['first ship', 'update'] as const) {
    it(`${kind}: an absent scan and a conflict end after one read, with no sleep and no review`, async () => {
      const { w, run } = await readyToShip(kind)
      scanAbsent(w)
      w.deps.mergeReading = answers(w)
      const result = await run()
      expect(result.kind, result.message).toBe(kind === 'first ship' ? 'opened' : 'updated')
      expect(w.scanReads).toHaveLength(1)
      expect(w.sleeps).toEqual([])
      expect(w.reviews).toEqual([])
      expect(result.message).toContain(STATED)
      expect(result.message).toContain('starts no pull request checks')
      expect(result.message).toContain(`${SHIP} claude`)
      expect(result.message).not.toContain('bun apps/cli/src/index.ts vibe review')
      expect(result.message).not.toContain('vinaya vibe review')
      expect(result.message).not.toContain('has not started')
    })

    it(`${kind}: a conflict first reported on the third read ends the wait there`, async () => {
      const { w, run } = await readyToShip(kind)
      scanAbsent(w)
      w.deps.mergeReading = () => answers(w, w.scanReads.length < 3 ? { mergeable: 'UNKNOWN' } : {})()
      const result = await run()
      expect(w.scanReads).toHaveLength(3)
      expect(w.sleeps).toHaveLength(2)
      expect(w.reviews).toEqual([])
      expect(result.message).toContain(STATED)
    })

    it(`${kind}: a posted review ends with the conflict beside the line on the required checks`, async () => {
      const { w, run } = await readyToShip(kind)
      w.deps.mergeReading = answers(w)
      const result = await run()
      expect(w.reviews).toEqual(['7 claude'])
      const [checks, conflict] = result.message.split('\n').slice(-2)
      expect(checks).toContain('Required checks on')
      expect(conflict).toContain(STATED)
    })

    it(`${kind}: a refused review with the scan present names the conflict too`, async () => {
      const { w, run } = await readyToShip(kind)
      w.deps.mergeReading = answers(w)
      w.deps.review = async () => ({ kind: 'refused', message: 'A finding.' })
      const result = await run()
      expect(result.message).toContain('A finding.')
      expect(result.message.split('\n').at(-1)).toContain(STATED)
    })

    it(`${kind}: a review refused for the conflict names no review command`, async () => {
      const { w, run } = await readyToShip(kind)
      w.deps.review = async () => ({ kind: 'refused', message: 'The conflict answer.', conflict: true })
      const result = await run()
      expect(result.message).toContain('The review was refused: The conflict answer.')
      expect(result.message).not.toContain('resume')
    })

    const unstated: [string, (w: World) => VibeShipDeps['mergeReading']][] = [
      ['an unsettled answer', (w) => answers(w, { mergeable: 'UNKNOWN' })],
      ['a conflict reported for another commit', (w) => answers(w, { head: 'd'.repeat(40) })],
      [
        'a read that throws',
        () => () => {
          throw new Error('forge unreachable')
        }
      ]
    ]
    for (const [name, reading] of unstated) {
      it(`${kind}: ${name} waits, reviews and answers as before`, async () => {
        const { w, run } = await readyToShip(kind)
        w.deps.mergeReading = reading(w)
        w.scanQueue.push('absent', 'present')
        const result = await run()
        expect(w.sleeps).toHaveLength(1)
        expect(w.reviews).toEqual(['7 claude'])
        expect(result.message).not.toContain('conflicts with')
      })

      it(`${kind}: ${name} with the scan never starting gives the text on a scan not started`, async () => {
        const { w, run } = await readyToShip(kind)
        w.deps.mergeReading = reading(w)
        scanAbsent(w)
        const result = await run()
        expect(result.message).toContain('has not started')
        expect(result.message).not.toContain('conflicts with')
      })
    }
  }
})

describe('vibe ship with vibeAutoMerge', () => {
  type Pr = { check: 'SUCCESS' | 'FAILURE' | 'RUNNING' }

  /** The real merge step over a fake code host: the pull request is the world's, its one required check is `pr.check`. */
  function autoMerge(w: World, pr: Pr, over: Partial<MergeStepDeps> = {}) {
    const merges: string[] = []
    const writes: string[] = []
    const notices: MergeNoticeSeen[] = []
    const lines: string[] = []
    // Read once, on the first ask: a wait of an hour asks many times.
    let shipped: string | undefined
    const head = () => (shipped ??= git(w.remote, 'rev-parse', `refs/heads/task/issue-${ISSUE}`))
    const steps: MergeStepDeps = {
      repo: { owner: 'acme', repo: 'widgets' },
      readFactoryMode: () => true,
      readRequiredCheck: () => null,
      readBranchRequiredChecks: () => ({ names: [] }),
      readPrincipals: () => ['principal-login'],
      readPublishedHead: () => head(),
      readReading: () => ({
        number: 7,
        branch: `task/issue-${ISSUE}`,
        baseRef: 'main',
        author: 'principal-login',
        head: head(),
        mergeable: 'MERGEABLE',
        mergeState: pr.check === 'SUCCESS' ? 'CLEAN' : 'UNSTABLE',
        facts: { head: head(), ci: 'green', gate: 'green', codeReview: 'APPROVE', security: 'PASS' },
        checks: {
          head: head(),
          runs: [
            {
              name: 'ci',
              required: true,
              status: pr.check === 'RUNNING' ? 'IN_PROGRESS' : 'COMPLETED',
              conclusion: pr.check === 'RUNNING' ? null : pr.check,
              stepCount: 3,
              checkSuiteId: 1,
              startedAt: '2026-01-01T00:00:00Z'
            }
          ],
          statuses: []
        },
        workflowRuns: [],
        unconsumedSendBack: false,
        rulingAfterPublication: false
      }),
      isReleasePr: () => false,
      merge: async (number, at) => {
        merges.push(`${number} ${at}`)
        if (w.pull) w.pull.state = 'merged'
      },
      recordWrite: ({ action, target }) => writes.push(`${action} ${target}`),
      notice: (seen) => {
        notices.push(seen)
      },
      ...over
    }
    w.deps.autoMergeSetting = () => ({ on: true })
    w.deps.mergeStepDeps = () => steps
    w.deps.out = (line) => lines.push(line)
    return { merges, writes, notices, lines, steps }
  }

  async function ship(w: World) {
    expect((await runVibeShip({ agent: 'claude' }, w.deps)).kind).toBe('stopped')
    const result = await runVibeShip({ approve: FINGERPRINT }, w.deps)
    expect(result.kind, result.message).toBe('opened')
    return result.message
  }

  const head = (w: World) => git(w.work, 'rev-parse', 'HEAD')

  it('off: builds no merge step and ends on the required checks as before', async () => {
    const w = world()
    const message = await ship(w)
    expect(message).not.toMatch(/Merged|Not merged/)
    expect(message.split('\n').at(-1)).toContain(`Required checks on ${head(w)}: still running.`)
  })

  it('on and green: waits for the running check, merges the shipped commit once and records it', async () => {
    const w = world()
    const pr: Pr = { check: 'RUNNING' }
    const host = autoMerge(w, pr)
    w.deps.sleep = async () => {
      pr.check = 'SUCCESS'
    }
    const message = await ship(w)
    expect(host.merges).toEqual([`7 ${head(w)}`])
    expect(host.writes).toEqual(['pr merge acme/widgets#7'])
    expect(message.split('\n').at(-1)).toContain('Merged https://example.test/pull/7')
    expect(message).not.toContain('not ready to merge')
    expect(host.lines.join('\n')).toContain('check ci is in_progress')

    const again = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(again.kind, again.message).toBe('updated')
    expect(again.message).toContain('Merged already')
    expect(host.merges).toHaveLength(1)
  })

  it('on and a required name absent: does not merge, and merges once it has passed', async () => {
    const w = world()
    const names = ['ci', 'e2e']
    const host = autoMerge(w, { check: 'SUCCESS' }, { readBranchRequiredChecks: () => ({ names }) })
    const reading = host.steps.readReading
    let reported = false
    host.steps.readReading = (...args) => {
      const seen = reading(...args)
      if (seen && reported) seen.checks.runs.push({ ...seen.checks.runs[0]!, name: 'e2e' })
      return seen
    }
    w.deps.sleep = async () => {
      expect(host.merges).toEqual([])
      reported = true
    }
    const message = await ship(w)
    expect(host.lines.join('\n')).toContain('the base branch requires e2e, which has not reported on the head')
    expect(host.merges).toEqual([`7 ${head(w)}`])
    expect(message.split('\n').at(-1)).toContain('Merged https://example.test/pull/7')
  })

  it('on and red: merges nothing and says which check', async () => {
    const w = world()
    const host = autoMerge(w, { check: 'FAILURE' })
    const message = await ship(w)
    expect(host.merges).toEqual([])
    expect(message).toContain('Not merged: ')
    expect(message).toContain('required check ci is completed failure')
    expect(message).toContain('vinaya vibe ship --agent claude')
  })

  it('on and a listed part touched: merges nothing and asks the named person', async () => {
    const w = world()
    const host = autoMerge(
      w,
      { check: 'SUCCESS' },
      {
        readRiskyChanges: () => [{ name: 'the feature', paths: ['src/**'], person: 'owner' }],
        readChangedFiles: () => ({ baseOid: 'c'.repeat(40), files: ['src/feature.ts'] })
      }
    )
    const message = await ship(w)
    expect(host.merges).toEqual([])
    expect(message).toContain('Not merged: waiting for a person to merge: the feature (src/feature.ts) — @owner')
    expect(host.notices.map((seen) => seen.outcome.kind)).toEqual(['ready_to_merge'])
  })

  it('a personal file holds it off: no merge step, and the ship says why', async () => {
    const w = world()
    const host = autoMerge(w, { check: 'SUCCESS' })
    writeFileSync(join(w.main, 'vinaya.config.local.json'), '{"vibeAutoMerge":false}')
    w.deps.autoMergeSetting = () => readVibeAutoMergeSetting({ vibeAutoMerge: true } as VinayaConfig, w.work)
    const message = await ship(w)
    expect(host.merges).toEqual([])
    expect(message).toContain('it sets vibeAutoMerge to false, waiting for a person to merge')
  })

  it('a refused review never merges', async () => {
    const w = world({ reviewRefusal: 'security: FAIL' })
    const host = autoMerge(w, { check: 'SUCCESS' })
    const message = await ship(w)
    expect(host.merges).toEqual([])
    expect(message).toContain('Not merged: no approving reviews')
  })

  it('a paused computer merges nothing', async () => {
    const w = world()
    const host = autoMerge(
      w,
      { check: 'SUCCESS' },
      { hostPause: () => ({ kind: 'paused', pausedBy: 'principal-login', pausedAt: '2026-01-01T00:00:00Z' }) }
    )
    const message = await ship(w)
    expect(host.merges).toEqual([])
    expect(message).toContain('this computer is paused')
  })

  it('a check that never finishes stops at the bound', async () => {
    const w = world()
    const host = autoMerge(w, { check: 'RUNNING' })
    w.deps.pullRequestOf = async () => null
    const message = await ship(w)
    expect(host.merges).toEqual([])
    expect(message).toContain('Not merged: timed out after 60 minutes')
    // One wait of thirty seconds for each half minute of the hour.
    expect(w.sleeps).toHaveLength(120)
  })

  it('a later update of the open pull request merges the new commit', async () => {
    const w = world()
    await shipFirst(w, 'claude')
    const host = autoMerge(w, { check: 'SUCCESS' })
    const next = commitOnBranch(w, 'docs/guide.md', 'the guide\n')
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('updated')
    expect(host.merges).toEqual([`7 ${next}`])
    expect(result.message.split('\n').at(-1)).toContain('Merged https://example.test/pull/7')
  })
})

describe("the ship command's list of a pull request's comments", () => {
  it('asks the code host for each page at the same address', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vibe-ship-comments-'))
    try {
      const log = join(dir, 'calls.log')
      writeFileSync(join(dir, 'gh'), `#!/bin/sh\necho "$*" >> '${log}'\necho '[]'\n`, { mode: 0o755 })
      const helpers = join(import.meta.dir, '../../../../../kernel/adapters/code-host/github/pull-request-rest.ts')
      writeFileSync(
        join(dir, 'list.ts'),
        `import { listPullRequestRestComments } from ${JSON.stringify(helpers)}
await listPullRequestRestComments('o/r', 5)\n`
      )
      execFileSync('bun', [join(dir, 'list.ts')], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }
      })
      expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
        'api repos/o/r/issues/5/comments?per_page=100&page=1'
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the summary on a shipped pull request', () => {
  const ACCOUNT = 'Adds the shine feature so the page can glow. It reads no configuration.'
  const opensWith = (body: string, summary: string) => {
    expect(body.replace(/\r\n/g, '\n').startsWith(`${summary}\n\n# Details for the agents\n\n`), body).toBe(true)
    expect(body.split('# Details for the agents')).toHaveLength(2)
  }

  for (const agent of ['claude', 'codex'] as const) {
    it(`on ${agent}, the Issue and the first pull request carry the account, and an update keeps it`, async () => {
      const w = world()
      await shipFirst(w, agent)
      expect(w.issues.get(ISSUE)?.body).toContain(`## Summary\n\n${ACCOUNT}\n`)
      opensWith(w.programCwds.created ?? '', ACCOUNT)
      opensWith(w.pull?.body ?? '', ACCOUNT)

      commitOnBranch(w, 'src/more.ts', 'export const more = 1\n')
      const result = await runVibeShip({ agent }, w.deps)
      expect(result.kind, result.message).toBe('updated')
      expect(w.issues.get(ISSUE)?.body).toContain(`## Summary\n\n${ACCOUNT}\n`)
      opensWith(w.pull?.body ?? '', ACCOUNT)
    })

    it(`on ${agent}, an unchanged commit still moves an old pull request under a summary from the title`, async () => {
      const w = world()
      await shipFirst(w, agent)
      const issue = w.issues.get(ISSUE)!
      w.issues.set(ISSUE, { ...issue, body: issue.body.replace(`## Summary\n\n${ACCOUNT}\n\n`, '') })
      expect(w.issues.get(ISSUE)?.body).not.toContain('## Summary')
      const pull = w.pull!
      pull.body = pull.body.slice(pull.body.indexOf('# Details for the agents') + '# Details for the agents\n\n'.length)
      const calls = w.calls.length

      const result = await runVibeShip({ agent }, w.deps)
      expect(result.kind, result.message).toBe('updated')
      expect(w.calls.slice(calls)).toContain('program pr-report --push --body-file')
      opensWith(w.pull?.body ?? '', 'This change covers the feature.')
      expect(w.issues.get(ISSUE)?.body).not.toContain('## Summary')
    })
  }

  it('refuses an account over the word limit at the real whole-draft check', async () => {
    const w = world()
    const dispatch = w.deps.dispatch
    const long = Array.from({ length: SUMMARY_WORD_LIMIT + 1 }, () => 'glow').join(' ')
    w.deps.dispatch = async (role, agent, prompt, opts) => {
      expect(prompt).toContain(`at most \`${SUMMARY_WORD_LIMIT}\` words`)
      const handle = await dispatch(role, agent, prompt, opts)
      const stored = w.drafts.get(vibeDraftName('feature/shine'))
      if (stored) stored.draft.tasks[0]!.body = SHORT_BODY.replace('It reads no configuration.', `${long}.`)
      return handle
    }
    const result = await runVibeShip({ agent: 'claude' }, w.deps)
    expect(result.kind, result.message).toBe('stopped')
    expect((await wholeDraftBlocking(w)).join('\n')).toContain('Summary')
  })
})
