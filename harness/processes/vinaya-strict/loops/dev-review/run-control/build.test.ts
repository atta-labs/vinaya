import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCheckoutFile } from '@harness/workflow/tools/task-contract/forge/forge-write.js'
import { checkIssuePremises } from '@harness/workflow/tools/task-contract/issue-validation.js'
import { draftFingerprint, parsePlanDraft, type PlanDraft } from '@harness/workflow/tools/plan-draft/draft.js'
import { resolveRemoteDefaultBranch } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { plannerAgentFromEnv } from '@harness/workflow/thinking/planner/tools/planner-operations.js'
import {
  type BuildDeps,
  buildPlannerPrompt,
  buildTrancheName,
  liveTrustAnchor,
  plannerVendorEnv,
  runBuild,
  shippedTaskTemplate
} from './build.js'
import {
  batchCompletionPath,
  BatchHeldDifferentlyError,
  batchRecordPath,
  EVERY_PLAN_BATCH,
  recordBatch,
  recordBatchCompletion
} from './batch-record.js'
import { batchProcessRecordPath, claimBatchProcess, releaseBatchProcess } from './batch-background.js'
import type { ProcessSnapshot } from '../dispatch/dispatch.js'
import { draftFilePath, takePlanLock, writePlanDraft } from '@harness/workflow/tools/plan-draft/store.js'
import { planTrancheHasIssues, readForgeLogin, refusalFindings, WITHHELD_PLANNER_TOOLS } from './planner-seat.js'
import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker.js'
import { refusingGh } from '@harness/workflow/tests/tracker-only-world.js'
import { findingsRefusal } from '@harness/workflow/thinking/planner/tools/planner-tools.js'
import type { BuildStopKind } from './start-refusal.js'

const DOCUMENT = '# Export\n\n- A reader exports a list as a file.\n- The export runs at night.\n'
const TRANCHE = 'export-lists-v1'
const FILE = 'docs/export-lists.md'

let root = ''
let work = ''
const savedEnv: Record<string, string | undefined> = {}
let gitConfigDir = ''
beforeAll(() => {
  // Every git call here, the library's included, reads a scratch identity and no machine-wide hook setting.
  gitConfigDir = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-build-gitconfig-')))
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

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** A bare remote on `main` and a checkout at its tip, holding the document. */
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-build-')))
  work = join(root, 'work')
  git(root, 'init', '--bare', '-b', 'main', join(root, 'origin.git'))
  git(root, 'clone', join(root, 'origin.git'), work)
  mkdirSync(join(work, 'docs'))
  writeFileSync(join(work, FILE), DOCUMENT)
  writeFileSync(join(work, 'code.ts'), 'export const one = 1\n')
  git(work, 'add', '.')
  git(work, 'commit', '-m', 'base')
  git(work, 'push', 'origin', 'main')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

type World = {
  deps: BuildDeps
  /** The stored draft, as the Planner's tool server would hold it. */
  plan: { draft: PlanDraft | null }
  /** Every writing or judging step, in order. */
  calls: string[]
  /** The vendor each Planner tool server was started for. */
  seats: string[]
  prompts: string[]
  records: [string, BuildStopKind | null][]
  /** What the fakes answer. */
  answers: {
    checkFindings: string[]
    checkError: string | null
    reviewFindings: { task: number | null; question: number; resolution: string; needsPerson?: boolean }[]
    reviewError: string | null
    /** The reasons the next review rounds are lost for, one each. */
    reviewLosses: string[]
    batchError: string | null
    publishError: string | null
    writeBeforeRefusal: boolean
    plannerFails: boolean
    approveRefusal: string | null
    roundsAllowed: number
    /** The usage limits the next review rounds meet, one each. */
    reviewLimits: { agent: 'claude' | 'codex'; resetAtMs: number | null }[]
  }
  /** The number of each task whose Issue was written, one entry per write. */
  writes: number[]
  /** The published Issue numbers each batch start was given. */
  handed: (number[] | undefined)[]
  /** The scope document each review round judged. */
  judged: (string | undefined)[]
  /** This computer's process table, as the readers of a batch see it. */
  processes: Map<number, ProcessSnapshot>
}

const REPO = { owner: 'owner', repo: 'repo' }
const batchScope = (batch: string) => ({ batch, repo: REPO })
const runtimeOf = () => join(root, 'runtime')

/** A batch process records itself in its real file; `parent` makes it the move of that live process onto new source. */
function recordProcess(processes: Map<number, ProcessSnapshot>, batch: string, pid: number, parent = 1): void {
  processes.set(pid, { ppid: parent, startedAt: `start-${pid}`, command: 'vinaya batch run' })
  claimBatchProcess(runtimeOf(), batchScope(batch), randomUUID(), null, {
    pid,
    ppid: parent,
    snapshot: (of) => processes.get(of) ?? null
  })
}

/** The coordinator's message for a review lost for `reason`. */
const lostWords = (reason: string): string =>
  `the round on claude-code produced no review (${reason}): the detail. It is not counted.`

function world(over: Partial<BuildDeps> = {}): World {
  const plan: World['plan'] = { draft: null }
  const calls: string[] = []
  const seats: string[] = []
  const prompts: string[] = []
  const records: World['records'] = []
  const judged: (string | undefined)[] = []
  const answers: World['answers'] = {
    checkFindings: [],
    checkError: null,
    reviewFindings: [],
    reviewError: null,
    reviewLosses: [],
    batchError: null,
    publishError: null,
    writeBeforeRefusal: true,
    plannerFails: false,
    approveRefusal: null,
    roundsAllowed: 3,
    reviewLimits: []
  }
  const writes: number[] = []
  const handed: World['handed'] = []
  const processes: World['processes'] = new Map()
  const configuration = new Map<string, number>()
  // One round's result, applying to the exact draft it judged.
  let round: { fingerprint: string; approved: boolean } | null = null
  let rounds = 0
  const principal = new Set<string>()
  const openFindings = () => answers.reviewFindings.map((f, i) => ({ id: `r1-f${i + 1}`, ...f }))
  const deps: BuildDeps = {
    recordBuild: (plan, stop) => records.push([plan, stop]),
    cwd: work,
    env: {},
    runtimeDir: () => join(root, 'runtime'),
    remoteDefault: (cwd) => resolveRemoteDefaultBranch(cwd),
    planner: (_cwd, agent) => {
      seats.push(agent)
      return {
        call: async (tool, args) => {
          const draft = plan.draft
          const refusal = (...messages: string[]) =>
            ({ ok: false, message: messages[0] as string, findings: messages }) as const
          if (tool === 'plan_draft_submit') {
            const { expectedFingerprint: _expected, ...draftInput } = args
            const parsed = parsePlanDraft(draftInput)
            if (!parsed.ok) return refusal(...parsed.errors)
            plan.draft = parsed.draft
            writePlanDraft(deps.runtimeDir(), parsed.draft)
            return { ok: true, result: { fingerprint: draftFingerprint(parsed.draft) } }
          }
          if (draft === null || draft.tranche !== args.tranche) return refusal('no draft is stored')
          const fingerprint = draftFingerprint(draft)
          if (tool === 'plan_draft_read') return { ok: true, result: { draft, fingerprint } }
          if (tool === 'plan_draft_check') {
            if (answers.checkError !== null) return { ok: false, message: answers.checkError }
            return answers.checkFindings.length > 0
              ? refusal(...answers.checkFindings)
              : { ok: true, result: { fingerprint, warnings: [] } }
          }
          if (tool === 'plan_review_status') {
            const applies = round?.fingerprint === fingerprint
            const status = {
              fingerprint,
              roundsSpent: rounds,
              roundsAllowed: answers.roundsAllowed,
              stopped: false,
              approved: applies && round?.approved === true,
              stale: round !== null && !applies,
              principalApproved: principal.has(fingerprint),
              configurationApproved: configuration.has(fingerprint),
              configurationRound: configuration.get(fingerprint) ?? null,
              openFindings: openFindings(),
              decisions: []
            }
            return { ok: true, result: { status } }
          }
          calls.push(args.by === undefined ? tool : `${tool} by=${args.by}`)
          if (tool === 'plan_review_start') {
            if (answers.reviewError !== null) return refusal(answers.reviewError)
            const lostReview = answers.reviewLosses.shift()
            if (lostReview) return { ...refusal(lostWords(lostReview)), lostReview }
            const usageLimit = answers.reviewLimits.shift()
            if (usageLimit) return { ...refusal('the round produced no review (usage_limit)'), usageLimit }
            judged.push(draft.scopeDocument)
            rounds++
            round = { fingerprint, approved: answers.reviewFindings.length === 0 }
            const verdict = round.approved ? 'approved' : 'not_approved'
            return { ok: true, result: { round: rounds, fingerprint, verdict, openFindings: openFindings() } }
          }
          if (tool === 'plan_approve') {
            // The Principal's approval that is there already is the answer, whoever asks.
            if (args.by !== undefined && principal.has(fingerprint)) {
              return { ok: true, result: { approval: { fingerprint, afterRounds: rounds } } }
            }
            if (args.by === undefined) {
              principal.add(fingerprint)
              return { ok: true, result: {} }
            }
            if (answers.approveRefusal !== null) return refusal(answers.approveRefusal)
            configuration.set(fingerprint, rounds)
            return { ok: true, result: { approval: { fingerprint, by: args.by, round: rounds } } }
          }
          if (tool === 'plan_publish') {
            if (!principal.has(fingerprint) && !configuration.has(fingerprint)) return refusal('not approved')
            const pending = draft.tasks.filter((t) => t.issue === null)
            // A refused publication can stop before or after writing the first task.
            if (answers.publishError !== null) {
              const written = answers.writeBeforeRefusal ? pending[0] : undefined
              if (written !== undefined) {
                writes.push(written.number)
                plan.draft = {
                  ...draft,
                  tasks: draft.tasks.map((t) => (t === written ? { ...t, issue: 100 + t.number } : t))
                }
              }
              return refusal(answers.publishError)
            }
            writes.push(...pending.map((t) => t.number))
            plan.draft = { ...draft, tasks: draft.tasks.map((t) => ({ ...t, issue: 100 + t.number })) }
            return {
              ok: true,
              result: { tasks: plan.draft.tasks.map((t) => ({ task: t.number, issue: t.issue })) }
            }
          }
          return refusal(`unknown tool ${tool}`)
        },
        close: () => {}
      }
    },
    dispatch: async (role, agent, prompt, opts) => {
      calls.push(`dispatch ${role} ${agent} withheld=${opts.plannerSeat?.withheldTools.join(',')}`)
      prompts.push(prompt)
      if (answers.plannerFails) return { failureReason: 'timeout' } as never
      plan.draft = {
        schemaVersion: 1,
        tranche: TRANCHE,
        revision: git(work, 'rev-parse', 'HEAD'),
        reviewQuestionVersion: 'v1',
        tasks: [
          { number: 1, issue: null, title: 'Feat(app): Write the file', body: '`Depends-on: —`', labels: [] },
          {
            number: 2,
            issue: null,
            title: 'Feat(app): Offer the export',
            body: '**Dependency rationale** — `Depends-on: 1` `Conflicts-with: —`',
            labels: []
          }
        ],
        scope: [
          { item: 'A reader exports a list as a file.', disposition: { kind: 'delivered', task: 2 } },
          { item: 'The export runs at night.', disposition: { kind: 'left-out', reason: 'no time is named' } }
        ]
      }
      return { failureReason: undefined } as never
    },
    plannerSeat: () => ({ command: 'serve', args: [], withheldTools: WITHHELD_PLANNER_TOOLS }),
    doctrineCommand: () => 'vinaya doctrine --role planner --print',
    taskTemplate: shippedTaskTemplate,
    readActor: async () => 'principal-login',
    principals: () => ['principal-login'],
    loadTrustAnchor: () => null,
    trancheHasIssues: async () => false,
    startBatch: async (tranche, agent, publishedIssues) => {
      calls.push(`batch ${tranche} ${agent}`)
      handed.push(publishedIssues)
      if (answers.batchError !== null) throw new Error(answers.batchError)
      recordProcess(processes, tranche, 4242)
      return { pid: 4242, logFile: '/logs/batch.log', started: true }
    },
    loadBatch: async () => {},
    batchReaders: async () => ({
      repo: REPO,
      snapshot: (pid) => processes.get(pid) ?? null,
      startTime: () => null,
      isPidAlive: (pid) => processes.has(pid),
      startedAfterRecord: () => false
    }),
    processIdentity: () => ({ pid: 1, startTime: 'now' }),
    isAlive: () => false,
    now: () => Date.now(),
    sleep: async () => {
      throw new Error('this world has no clock to wait on')
    },
    out: () => {},
    ...over
  }
  return { deps, plan, calls, seats, prompts, answers, judged, writes, handed, records, processes }
}

const first = (w: World, agent: 'claude' | 'codex' = 'codex') => runBuild({ document: FILE, agent }, w.deps)
const fingerprintOf = (message: string): string => /Fingerprint: (\S+)/.exec(message)?.[1] ?? 'none printed'
const planners = (w: World) => w.calls.filter((call) => call.startsWith('dispatch')).length

describe('a build over the in-memory tracker with a `gh` that refuses every Issue request', () => {
  it('plans, publishes and starts the batch, and no call is refused', async () => {
    const tracker = createMemoryTracker({ user: 'principal-login' })
    let asked = 0
    const source = async () => {
      asked++
      return tracker
    }
    const guard = refusingGh()
    try {
      const w = world({
        readActor: () => readForgeLogin(source),
        trancheHasIssues: (tranche) => planTrancheHasIssues(tranche, source)
      })
      const waiting = await first(w)
      const started = await runBuild({ approve: fingerprintOf(waiting.message) }, w.deps)
      expect(started.kind, started.message).toBe('started')
      expect(asked).toBeGreaterThan(0)
      expect(guard.refused()).toEqual([])
    } finally {
      guard.restore()
    }
  })
})

describe('the named model and a failed sign-in', () => {
  it('runs the Planner and the batch on the named model', async () => {
    const models: (string | undefined)[] = []
    const w = world()
    const plain = w.deps.dispatch
    const deps: BuildDeps = {
      ...w.deps,
      dispatch: async (role, agent, prompt, opts) => {
        models.push(opts.model)
        return plain(role, agent, prompt, opts)
      },
      startBatch: async (tranche, agent, issues, model) => {
        models.push(model)
        return w.deps.startBatch(tranche, agent, issues)
      }
    }
    const waiting = await runBuild({ document: FILE, agent: 'codex', model: 'named-model' }, deps)
    await runBuild({ approve: fingerprintOf(waiting.message) }, deps)
    expect(models).toEqual(['named-model', 'named-model'])
  })

  it('ends a failed sign-in with the agent’s own reason and the next step', async () => {
    const w = world()
    const result = await runBuild(
      { document: FILE, agent: 'claude' },
      {
        ...w.deps,
        dispatch: async () =>
          ({ failureReason: 'crash', finalMessage: 'Failed to authenticate: OAuth session expired' }) as never
      }
    )
    expect(result.message).toContain(
      'claude said: Failed to authenticate: OAuth session expired. Sign in again with `claude auth login`'
    )
  })
})

describe('build records', () => {
  const on = () => ({ planning: { autoApprove: true } }) as never
  const finding = { task: null, question: 1, resolution: 'private finding text' }
  const stops: [BuildStopKind, (w: World) => void][] = [
    [
      'check_findings',
      (w) => {
        w.answers.checkFindings = [finding.resolution]
      }
    ],
    [
      'review_findings',
      (w) => {
        w.answers.reviewFindings = [finding]
      }
    ],
    [
      'person_needed',
      (w) => {
        w.answers.reviewFindings = [{ ...finding, needsPerson: true }]
      }
    ],
    [
      'review_failed',
      (w) => {
        w.answers.reviewError = 'no valid review'
      }
    ],
    [
      'planner_failed',
      (w) => {
        w.answers.plannerFails = true
      }
    ],
    [
      'publish_refused',
      (w) => {
        w.deps.loadTrustAnchor = on
        w.answers.publishError = 'could not publish'
      }
    ],
    [
      'checkout_not_current',
      (w) => {
        w.deps.remoteDefault = () => ({ branch: 'main', sha: 'a'.repeat(40) })
      }
    ],
    [
      'batch_not_started',
      (w) => {
        w.deps.loadTrustAnchor = on
        w.answers.batchError = 'no process'
      }
    ],
    [
      'other',
      (w) => {
        w.deps.trancheHasIssues = async () => {
          throw new Error('The Planner failed to publish')
        }
      }
    ]
  ]
  for (const [stop, arrange] of stops) {
    it(`records how it ended with ${stop}`, async () => {
      const w = world()
      arrange(w)
      expect((await first(w)).kind).toBe('refused')
      expect(w.records).toEqual([[TRANCHE, stop]])
    })
  }

  const holds: [string, Partial<BuildDeps>][] = [
    ['a guard holds automatic approval', { loadTrustAnchor: on, readActor: async () => 'someone' }],
    [
      'the configuration cannot be read',
      {
        loadTrustAnchor: () => {
          throw new Error('unreadable')
        }
      }
    ]
  ]
  for (const [name, deps] of holds) {
    it(`records how it ended when ${name}`, async () => {
      const w = world(deps)
      expect((await first(w)).kind).toBe('stopped')
      expect(w.records).toEqual([[TRANCHE, 'approval_held']])
    })
  }

  it('records how it ended when the document run starts a batch', async () => {
    const w = world({ loadTrustAnchor: on })
    expect((await first(w)).kind).toBe('started')
    expect(w.records).toEqual([[TRANCHE, null]])
  })

  it('records how it ended when the approving run starts a batch after a failed batch start', async () => {
    const w = world()
    const approve = fingerprintOf((await first(w)).message)
    w.answers.batchError = 'no process'
    expect((await runBuild({ approve }, w.deps)).kind).toBe('refused')
    w.answers.batchError = null
    expect((await runBuild({ approve }, w.deps)).kind).toBe('started')
    expect(w.records).toEqual([
      [TRANCHE, 'batch_not_started'],
      [TRANCHE, null]
    ])
  })

  it('records how it ended when the automatic approval call throws', async () => {
    const w = world({ loadTrustAnchor: on })
    const planner = w.deps.planner
    w.deps.planner = (cwd, agent) => {
      const seat = planner(cwd, agent)
      return {
        ...seat,
        call: async (tool, args) => {
          if (tool === 'plan_approve') throw new Error('the tool server is gone')
          return seat.call(tool, args)
        }
      }
    }
    expect((await first(w)).kind).toBe('refused')
    expect(w.records).toEqual([[TRANCHE, 'approval_held']])
  })

  for (const busy of ['plan_review_start', 'plan_approve', 'plan_publish']) {
    it(`records nothing when another operation holds the plan at ${busy}`, async () => {
      const w = world({ loadTrustAnchor: on })
      const planner = w.deps.planner
      w.deps.planner = (cwd, agent) => {
        const seat = planner(cwd, agent)
        return {
          ...seat,
          call: async (tool, args) =>
            tool === busy
              ? { ok: false, message: 'the plan is held', findings: ['the plan is held'], busy: true }
              : seat.call(tool, args)
        }
      }
      expect((await first(w)).message).toContain('the plan is held')
      expect(w.records).toEqual([])
    })
  }

  const running = { pid: 4242, logFile: null, started: false }
  for (const [name, handle] of [
    ['its own batch', running],
    ['the batch over every plan', { ...running, everyPlan: { agent: 'claude' as const } }]
  ] as const) {
    it(`records how it ended when ${name} already runs and takes the plan after a stop`, async () => {
      const w = world({ loadTrustAnchor: on, startBatch: async () => handle })
      w.answers.plannerFails = true
      await first(w)
      w.answers.plannerFails = false
      expect((await first(w)).kind).toBe('started')
      expect(w.records).toEqual([
        [TRANCHE, 'planner_failed'],
        [TRANCHE, null]
      ])
    })
  }

  it('records that it went on once, and again only after a later batch start failed', async () => {
    const w = world()
    const approve = fingerprintOf((await first(w)).message)
    const answering = (startBatch: BuildDeps['startBatch']) => runBuild({ approve }, { ...w.deps, startBatch })
    await answering(async () => running)
    await answering(async () => running)
    expect(w.records).toEqual([[TRANCHE, null]])
    await answering(async () => {
      throw new Error('no process')
    })
    await answering(async () => running)
    expect(w.records).toEqual([
      [TRANCHE, null],
      [TRANCHE, 'batch_not_started'],
      [TRANCHE, null]
    ])
  })

  it('records nothing when its batch is already running with other options', async () => {
    const w = world({
      loadTrustAnchor: on,
      startBatch: async () => {
        throw new BatchHeldDifferentlyError('already has live batch with different start options')
      }
    })
    expect((await first(w)).kind).toBe('refused')
    expect(w.records).toEqual([])
  })

  it('records how it ended before another build of the plan can start', async () => {
    const free: boolean[] = []
    const w = world({
      recordBuild: () => {
        const release = takePlanLock(join(root, 'runtime'), TRANCHE, 'build')
        free.push(release !== null)
        release?.()
      }
    })
    w.answers.plannerFails = true
    await first(w)
    w.answers.plannerFails = false
    w.answers.batchError = 'no process'
    await runBuild({ approve: fingerprintOf((await first(w)).message) }, w.deps)
    expect(free).toEqual([false, false])
  })

  it('records nothing when only waiting for the Principal', async () => {
    const w = world()
    expect((await first(w)).kind).toBe('stopped')
    expect(w.records).toEqual([])
  })

  it('records nothing when reporting a published plan', async () => {
    const w = world({ loadTrustAnchor: on })
    expect((await first(w)).kind).toBe('started')
    expect((await first(w)).kind).toBe('stopped')
    expect(w.records).toEqual([[TRANCHE, null]])
  })

  it('records nothing when there is no plan name', async () => {
    const w = world()
    expect((await runBuild({ document: 'missing.md', agent: 'codex' }, w.deps)).kind).toBe('refused')
    expect((await runBuild({ approve: 'unknown' }, w.deps)).kind).toBe('refused')
    expect(w.records).toEqual([])
  })

  it('records how it ended without changing the return value when the recorder throws', async () => {
    const w = world({
      recordBuild: () => {
        throw new Error('Log is unavailable')
      }
    })
    w.answers.reviewError = 'reviewer unavailable'
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('reviewer unavailable')
    expect(Object.keys(result).sort()).toEqual(['kind', 'message'])
  })
})

describe('the first run on a document', () => {
  it('starts a Planner without the approval and publish tools, and stops with the plan and its fingerprint', async () => {
    const w = world()
    const result = await first(w)
    expect(result.kind).toBe('stopped')
    expect(w.calls).toEqual(['dispatch planner codex withheld=plan_approve,plan_publish', 'plan_review_start'])
    expect(result.message).toContain(`\`${TRANCHE}\``)
    expect(result.message).toContain('  1. Feat(app): Write the file\n')
    expect(result.message).toContain('\n  2. Feat(app): Offer the export (after 1)\n')
    expect(result.message).toContain('The export runs at night. (no time is named)')
    expect(fingerprintOf(result.message)).toBe(draftFingerprint(w.plan.draft as PlanDraft))
    expect(result.message).toContain(`vinaya build --approve ${fingerprintOf(result.message)}`)
    expect(w.prompts[0]).toContain(DOCUMENT)
  })

  it('gives the plan review the document itself as the agreed scope, whatever the Planner stored', async () => {
    const w = world()
    await first(w)
    expect(w.judged).toEqual([DOCUMENT])
    expect(w.plan.draft?.reviewQuestionVersion).toBe('1')
  })

  it('stops on a failing plan check with every finding, no review round and no fingerprint', async () => {
    const w = world()
    w.answers.checkFindings = ['task 1: no Surface', 'task 2: no Test plan']
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('- task 1: no Surface\n- task 2: no Test plan')
    expect(result.message).not.toContain('--approve')
    expect(w.calls).not.toContain('plan_review_start')
  })

  it('stops on a blocking review finding with no fingerprint, and approving that plan is refused', async () => {
    const w = world()
    w.answers.reviewFindings = [{ task: null, question: 6, resolution: 'assign the item about nights' }]
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('- the plan, question 6: assign the item about nights')
    expect(result.message).not.toContain('--approve')
    const approve = await runBuild({ approve: draftFingerprint(w.plan.draft as PlanDraft) }, w.deps)
    expect(approve.kind).toBe('refused')
    expect(w.calls).not.toContain('plan_approve')
  })

  it('refuses, starting no Planner, a missing, empty or binary document and a checkout that is not the default tip', async () => {
    const w = world()
    expect((await runBuild({ document: 'docs/none.md', agent: 'claude' }, w.deps)).message).toContain('no file')
    writeFileSync(join(work, 'empty.md'), ' \n')
    expect((await runBuild({ document: 'empty.md', agent: 'claude' }, w.deps)).message).toContain('is empty')
    writeFileSync(join(work, 'image.md'), Buffer.from([0xff, 0xfe, 0x00]))
    expect((await runBuild({ document: 'image.md', agent: 'claude' }, w.deps)).message).toContain('not a text file')
    writeFileSync(join(work, 'code.ts'), 'export const one = 2\n')
    expect((await first(w)).message).toContain('uncommitted changes')
    git(work, 'commit', '-am', 'ahead')
    expect((await first(w)).message).toContain('the remote default branch')
    expect(w.calls).toEqual([])
    expect(existsSync(join(root, 'runtime', 'build'))).toBe(false)
  })

  it("accepts the document's own uncommitted text, and a document outside the repository", async () => {
    const w = world()
    writeFileSync(join(work, FILE), `${DOCUMENT}- One more item.\n`)
    expect((await first(w)).kind).toBe('stopped')
    writeFileSync(join(work, FILE), DOCUMENT)
    const outside = world({ runtimeDir: () => join(root, 'other-runtime') })
    writeFileSync(join(root, 'export-lists.md'), DOCUMENT)
    const result = await runBuild({ document: join(root, 'export-lists.md'), agent: 'claude' }, outside.deps)
    expect(result.kind).toBe('stopped')
  })

  it('refuses a tranche name that already holds a plan, Issues or another document', async () => {
    const issues = world({ trancheHasIssues: async () => true })
    expect((await first(issues)).message).toContain('already holds Issues')
    const w = world()
    await first(w)
    writeFileSync(join(work, 'export-lists.txt'), 'Another idea.\n')
    const other = await runBuild({ document: 'export-lists.txt', agent: 'codex' }, w.deps)
    expect(other.message).toContain(`already built from ${FILE}`)
    rmSync(join(root, 'runtime'), { recursive: true })
    expect((await first(w)).message).toContain('not made from this document')
    expect(planners(issues)).toBe(0)
    expect(planners(w)).toBe(1)
  })

  it('never takes a tool server that cannot answer for a document with no plan', async () => {
    const w = world({
      planner: () => ({ call: async () => ({ ok: false, message: 'could not start' }), close: () => {} })
    })
    expect(await first(w)).toEqual({
      kind: 'refused',
      message: `The stored plan \`${TRANCHE}\` could not be read: could not start`
    })
    expect(w.calls).toEqual([])
  })
})

describe('the message that asks for approval', () => {
  const taskText = (objectives: string[], folders: string, depends = '') =>
    [
      depends,
      '## Objectives',
      '',
      ...objectives.map((text, i) => `O${i + 1}. ${text}`),
      '',
      '## Surface',
      '',
      `in: ${folders}`,
      'out: packages',
      ''
    ].join('\n')
  const WRITE = taskText(
    [
      'A reader saves the list they are looking at as a file, with every row of it and the columns in the order shown on the screen, however long the list is.',
      'A list with no row gives a file that holds only the column names.'
    ],
    '`apps/web/export`, `.changeset`'
  )
  const OFFER = taskText(
    ['The menu of a list offers the export.'],
    'apps/web/menu',
    '**Dependency rationale** \u2014 `Depends-on: 1` `Conflicts-with: \u2014`'
  )

  /** The Planner stores its two tasks with these texts. */
  function planning(w: World, bodies: string[]) {
    const dispatch = w.deps.dispatch
    w.deps.dispatch = async (...args) => {
      const handle = await dispatch(...args)
      const draft = w.plan.draft as PlanDraft
      w.plan.draft = { ...draft, tasks: draft.tasks.map((t, i) => ({ ...t, body: bodies[i] as string })) }
      return handle
    }
  }

  /** Stores another plan before the review round reads it, after it judged one, or both. */
  function changing(w: World, when: ('before' | 'after')[]) {
    const planner = w.deps.planner
    const change = (note: string) => {
      const draft = w.plan.draft as PlanDraft
      w.plan.draft = {
        ...draft,
        tasks: draft.tasks.map((t) => ({ ...t, body: t.body.replace(/O1\. .*/, `O1. ${note}`) }))
      }
    }
    w.deps.planner = (cwd, agent) => {
      const seat = planner(cwd, agent)
      return {
        ...seat,
        call: async (tool, args) => {
          if (tool !== 'plan_review_start') return seat.call(tool, args)
          if (when.includes('before')) change('Changed before the round.')
          const answer = await seat.call(tool, args)
          if (when.includes('after')) change('Changed after the round.')
          return answer
        }
      }
    }
  }

  it('waits for approval with every objective and folder of each task, and the file of the stored plan', async () => {
    const w = world()
    planning(w, [WRITE, OFFER])
    const result = await first(w)
    const fingerprint = draftFingerprint(w.plan.draft as PlanDraft)
    const stored = draftFilePath(join(root, 'runtime'), TRANCHE)
    expect(existsSync(stored)).toBe(true)
    expect(result).toEqual({
      kind: 'stopped',
      message: [
        `The plan \`${TRANCHE}\` passed its checks and the plan review. Nothing is published yet.`,
        `Fingerprint: ${fingerprint}`,
        `Document: ${FILE}`,
        `The whole stored plan: ${stored}`,
        '',
        'Tasks, in order:',
        '  1. Feat(app): Write the file',
        '     Objectives:',
        '       O1. A reader saves the list they are looking at as a file, with every row of it and the columns in the order shown on the screen, however long the list is.',
        '       O2. A list with no row gives a file that holds only the column names.',
        '     May change: `apps/web/export`, `.changeset`',
        '  2. Feat(app): Offer the export (after 1)',
        '     Objectives:',
        '       O1. The menu of a list offers the export.',
        '     May change: apps/web/menu',
        '',
        'Left out of the plan:',
        '  - The export runs at night. (no time is named)',
        '',
        'To approve this plan, publish it and start its batch on codex, run:',
        `  vinaya build --approve ${fingerprint}`
      ].join('\n')
    })
  })

  it('waits for approval showing a task’s Summary under its title, and a task without one as before', async () => {
    const w = world()
    planning(w, [`## Summary\n\nYou can now save a list as a file.\nYou do nothing.\n\n${WRITE}`, OFFER])
    const { message } = await first(w)
    expect(message).toContain(
      [
        '  1. Feat(app): Write the file',
        '     You can now save a list as a file.',
        '     You do nothing.',
        '     Objectives:'
      ].join('\n')
    )
    expect(message).toContain(['  2. Feat(app): Offer the export (after 1)', '     Objectives:'].join('\n'))
    expect(message).not.toContain('## Summary')
  })

  it('waits for approval with a task whose text does not parse named as not readable', async () => {
    const w = world()
    planning(w, ['## Objectives\n\nA sentence with no number.\n', OFFER])
    const { message } = await first(w)
    expect(message).toContain(
      [
        '  1. Feat(app): Write the file',
        '     Objectives: could not be read from the text of this task.',
        '     May change: could not be read from the text of this task.',
        '  2. Feat(app): Offer the export (after 1)',
        '     Objectives:'
      ].join('\n')
    )
  })

  it('waits for approval with the reviewed plan when it changed after the round', async () => {
    const w = world()
    planning(w, [WRITE, OFFER])
    changing(w, ['after'])
    const { message } = await first(w)
    expect(message).toContain('O1. The menu of a list offers the export.')
    expect(message).not.toContain('Changed after the round.')
    expect(fingerprintOf(message)).not.toBe(draftFingerprint(w.plan.draft as PlanDraft))
  })

  it('waits for approval with the plan the round judged when it changed before the round read it', async () => {
    const w = world()
    planning(w, [WRITE, OFFER])
    changing(w, ['before'])
    const { message } = await first(w)
    expect(message).toContain('O1. Changed before the round.')
    expect(fingerprintOf(message)).toBe(draftFingerprint(w.plan.draft as PlanDraft))
  })

  it('waits for approval with nothing when the plan of the fingerprint is no longer stored', async () => {
    const w = world()
    planning(w, [WRITE, OFFER])
    changing(w, ['before', 'after'])
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(`run \`vinaya build ${FILE} --agent codex\` again`)
    expect(result.message).not.toContain('Fingerprint:')
  })
})

describe('approving a plan', () => {
  it('hands the batch start the Issue of every published task, until a batch is recorded', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w)).message)
    const started = await runBuild({ approve: fingerprint }, w.deps)
    const published = [...started.message.matchAll(/task \d+ as #(\d+)/g)].map((match) => Number(match[1]))
    expect(published).toHaveLength(2)
    await runBuild({ approve: fingerprint }, w.deps)
    expect(w.handed).toEqual([published, undefined])
  })

  it('publishes the plan, then starts the batch with the vendor of the first run', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w, 'codex')).message)
    w.calls.length = 0
    const result = await runBuild({ approve: fingerprint }, w.deps)
    expect(result.kind).toBe('started')
    expect(w.calls).toEqual(['plan_approve', 'plan_publish', `batch ${TRANCHE} codex`])
    expect(result.message).toContain('task 1 as #101, task 2 as #102')
    expect(result.message).toContain(`vinaya batch status ${TRANCHE}`)
  })

  it('refuses a fingerprint no plan waits under and names the ones that wait', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w)).message)
    const result = await runBuild({ approve: 'sha256:other' }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(`- ${TRANCHE}: ${fingerprint}`)
    expect(w.calls).not.toContain('plan_approve')
  })

  it('refuses a plan that changed after its fingerprint was printed', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w)).message)
    const draft = w.plan.draft as PlanDraft
    w.plan.draft = { ...draft, tasks: draft.tasks.map((t) => ({ ...t, title: `${t.title}, revised` })) }
    const result = await runBuild({ approve: fingerprint }, w.deps)
    expect(result.message).toContain('changed since the fingerprint')
    expect(w.calls).not.toContain('plan_approve')
  })

  it('refuses anyone but a configured Principal, and any agent session Vinaya dispatched', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w)).message)
    const stranger = await runBuild({ approve: fingerprint }, { ...w.deps, readActor: async () => 'someone' })
    expect(stranger.message).toContain('Only a configured Principal')
    const unread = await runBuild({ approve: fingerprint }, { ...w.deps, readActor: async () => null })
    expect(unread.message).toBe('Only a configured Principal can approve and publish a plan (no forge identity).')
    const agent = await runBuild({ approve: fingerprint }, { ...w.deps, env: { VINAYA_ROLE: 'planner' } })
    expect(agent.message).toContain('refuses inside a dispatched agent session')
    expect(w.calls).not.toContain('plan_approve')
  })

  it('starts no batch when publishing is refused, and resumes on the same fingerprint', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w)).message)
    w.answers.publishError = 'the forge could not be reached'
    expect((await runBuild({ approve: fingerprint }, w.deps)).message).toContain('the forge could not be reached')
    expect(w.calls.some((call) => call.startsWith('batch'))).toBe(false)
    const standing = await first(w)
    expect(standing.message).toContain('not fully published')
    expect(standing.message).toContain(`vinaya build --approve ${fingerprint}`)
    w.answers.publishError = null
    expect((await runBuild({ approve: fingerprint }, w.deps)).kind).toBe('started')
  })

  it('takes the fingerprint it prints for a plan reviewed and approved through the tools', async () => {
    const w = world()
    w.answers.reviewFindings = [{ task: 1, question: 2, resolution: 'name a check' }]
    expect((await first(w)).kind).toBe('refused')
    const draft = w.plan.draft as PlanDraft
    const revised = { ...draft, tasks: draft.tasks.map((t) => ({ ...t, body: `${t.body}\nrevised` })) }
    w.plan.draft = revised
    w.answers.reviewFindings = []
    const fingerprint = draftFingerprint(revised)
    const seat = w.deps.planner(work, 'codex')
    await seat.call('plan_review_start', { tranche: TRANCHE })
    await seat.call('plan_approve', { tranche: TRANCHE, fingerprint })
    expect((await first(w)).message).toContain(`vinaya build --approve ${fingerprint}`)
    const result = await runBuild({ approve: fingerprint }, w.deps)
    expect(result.message).not.toContain('No plan waits for approval')
    expect(result.kind).toBe('started')
    expect(w.calls.filter((call) => call === 'plan_publish')).toHaveLength(1)
  })

  it('publishes nothing twice when only the batch start failed', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w)).message)
    w.answers.batchError = 'Batch capacity 1 exceeds the configured maximum'
    const failed = await runBuild({ approve: fingerprint }, w.deps)
    expect(failed.kind).toBe('refused')
    expect(failed.message).toContain('exceeds the configured maximum')
    expect((await first(w)).message).toContain('Its batch has not started')
    w.answers.batchError = null
    expect((await runBuild({ approve: fingerprint }, w.deps)).kind).toBe('started')
    expect(w.calls.filter((call) => call === 'plan_publish')).toHaveLength(1)
  })
})

describe('a published Issue that got no review record', () => {
  /** The fake publication: it writes each Issue once, and posts no record for task 2 while its Issue is changed. */
  function publishing(w: World) {
    const state = { changed: true, writes: 0, records: new Set<number>(), printed: [] as string[] }
    const planner = w.deps.planner
    w.deps.out = (line) => state.printed.push(line)
    w.deps.planner = (cwd, agent) => {
      const seat = planner(cwd, agent)
      return {
        ...seat,
        call: async (tool, args) => {
          if (tool !== 'plan_publish') return seat.call(tool, args)
          state.writes += (w.plan.draft as PlanDraft).tasks.filter((t) => t.issue === null).length
          const answer = await seat.call(tool, args)
          if (!answer.ok) return answer
          const missing = {
            task: 2,
            issue: 102,
            check: 'plan-publish',
            message: 'Issue #102 of task 2 differs from the approved text',
            recovery: 'Edit Issue #102 to match the preview.'
          }
          state.records.add(1)
          if (!state.changed) state.records.add(2)
          const warnings = [{ check: 'gate', message: 'an ordinary remark', recovery: 'none' }]
          return {
            ok: true,
            result: {
              ...answer.result,
              warnings: state.changed ? [...warnings, missing] : warnings,
              withoutReviewRecord: state.changed ? [missing] : []
            }
          }
        }
      }
    }
    return state
  }

  it('refuses the approval, names the Issue and starts no batch; after the repair the same command does', async () => {
    const w = world()
    const state = publishing(w)
    const fingerprint = fingerprintOf((await first(w)).message)
    state.printed.length = 0
    const stopped = await runBuild({ approve: fingerprint }, w.deps)
    expect(stopped.kind).toBe('refused')
    expect(stopped.message).toContain('Issue #102 of task 2 differs')
    expect(stopped.message).toContain('Edit Issue #102 to match the preview.')
    expect(stopped.message).toContain(`vinaya build --approve ${fingerprint}`)
    expect(state.printed).toEqual(['Warning: an ordinary remark'])
    const record = JSON.parse(readFileSync(join(root, 'runtime', 'build', `${TRANCHE}.json`), 'utf8'))
    expect(record.issues).toBeUndefined()
    expect(w.calls.some((call) => call.startsWith('batch'))).toBe(false)

    state.changed = false
    state.printed.length = 0
    const resumed = await runBuild({ approve: fingerprint }, w.deps)
    expect(resumed.kind, resumed.message).toBe('started')
    expect(state.writes).toBe(2)
    expect([...state.records]).toEqual([1, 2])
    expect(state.printed).toEqual(['Warning: an ordinary remark'])
    expect(w.calls.filter((call) => call.startsWith('batch'))).toHaveLength(1)
  })
})

describe('a second run on the same document starts no second Planner', () => {
  it('while the plan waits for approval: it prints the same fingerprint and spends no review round', async () => {
    const w = world()
    const printed = await first(w)
    expect(await first(w, 'claude')).toEqual(printed)
    expect(planners(w)).toBe(1)
    expect(w.judged).toHaveLength(1)
    // The tool server is always started for the vendor that drafted the plan, once a record names it.
    expect(new Set(w.seats)).toEqual(new Set(['codex']))
  })

  it('after a blocking finding: an unrevised plan is not judged again, a revised one is, with the document', async () => {
    const w = world()
    w.answers.reviewFindings = [{ task: 1, question: 2, resolution: 'name a check' }]
    await first(w)
    expect((await first(w)).message).toContain('name a check')
    expect(w.judged).toHaveLength(1)
    const { scopeDocument: _dropped, ...draft } = w.plan.draft as PlanDraft
    w.plan.draft = { ...draft, tasks: draft.tasks.map((t) => ({ ...t, body: `${t.body}\nrevised` })) }
    w.answers.reviewFindings = []
    expect((await first(w)).kind).toBe('stopped')
    expect(w.judged).toEqual([DOCUMENT, DOCUMENT])
    expect(planners(w)).toBe(1)
  })

  it('once published and running: it points at the batch status', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w)).message)
    await runBuild({ approve: fingerprint }, w.deps)
    const result = await first(w)
    expect(result.kind).toBe('stopped')
    expect(result.message).toContain('is published: #101, #102')
    expect(result.message).toContain(`vinaya batch status ${TRANCHE}`)
    expect(planners(w)).toBe(1)
  })

  it('while the Planner still runs, and when the document changed after it was planned', async () => {
    const w = world()
    await first(w)
    const path = join(root, 'runtime', 'build', `${TRANCHE}.json`)
    const record = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify({ ...record, planning: { pid: 7, startTime: 'then' } }))
    const running = await runBuild({ document: FILE, agent: 'codex' }, { ...w.deps, isAlive: () => true })
    expect(running.message).toContain('process 7')
    writeFileSync(join(work, FILE), `${DOCUMENT}- One more item.\n`)
    expect((await first(w)).message).toContain('changed since the plan')
    expect(planners(w)).toBe(1)
  })

  it('when the plan it printed a fingerprint for is missing or cannot be read: it refuses', async () => {
    const w = world()
    await first(w)
    w.plan.draft = null
    const result = await first(w)
    expect(planners(w)).toBe(1)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(`The stored plan \`${TRANCHE}\` is missing or cannot be read`)
  })

  it('when a plan whose publication began is missing or cannot be read: it refuses', async () => {
    const w = world()
    await first(w)
    const path = join(root, 'runtime', 'build', `${TRANCHE}.json`)
    const { fingerprint: _dropped, ...record } = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify({ ...record, publishing: true }))
    w.plan.draft = null
    const result = await first(w)
    expect(planners(w)).toBe(1)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(`The stored plan \`${TRANCHE}\` is missing or cannot be read`)
  })

  it('but a Planner that ended with no plan stored is started again', async () => {
    const w = world()
    w.answers.plannerFails = true
    expect((await first(w)).message).toContain('The Planner dispatch on codex failed: timeout')
    w.answers.plannerFails = false
    expect((await first(w, 'claude')).kind).toBe('stopped')
    expect(w.calls[1]).toContain('dispatch planner claude')
  })
})

describe('the names and the prompt', () => {
  it('names the tranche after the file', () => {
    expect(buildTrancheName('docs/Export lists.md')).toBe('export-lists-v1')
    expect(buildTrancheName('/tmp/checkout-v3.txt')).toBe('checkout-v3')
    expect(() => buildTrancheName('docs/???.md')).toThrow('rename it')
  })

  it('keeps a document that holds code fences inside its own fence', () => {
    const text = 'Before\n```\ncode\n```\nafter'
    const prompt = buildPlannerPrompt({
      doctrineCommand: 'd',
      tranche: 't',
      revision: 'r',
      document: 'x.md',
      text,
      template: 'form'
    })
    expect(prompt).toContain(`\`\`\`\`text\n${text}\n\`\`\`\``)
  })

  it('starts the tool server so that it reads the vendor that drafted the plan, whatever shell runs the command', () => {
    for (const shell of [{}, { CLAUDECODE: '1' }, { CODEX_THREAD_ID: 't' }]) {
      expect(plannerAgentFromEnv(plannerVendorEnv('codex', shell))).toBe('codex')
      expect(plannerAgentFromEnv(plannerVendorEnv('claude', shell))).toBe('claude-code')
    }
  })
})

describe('build without a stop', () => {
  const on = () => ({ planning: { autoApprove: true } }) as never
  const turnedOn = (over: Partial<BuildDeps> = {}) => world({ loadTrustAnchor: on, ...over })
  const batches = (w: World) => w.calls.filter((call) => call.startsWith('batch')).length
  const approvals = (w: World) => w.calls.filter((call) => call.startsWith('plan_approve'))
  const again = `vinaya build ${FILE} --agent codex`
  const APPROVED = `The configuration approved the plan \`${TRANCHE}\` (planning.autoApprove), on plan review round 1.`
  const stranger = { readActor: async () => 'someone' }
  const dispatched = { env: { VINAYA_ROLE: 'developer' } }

  it('approves by the configuration, publishes and starts one batch in one run, naming the round', async () => {
    const w = turnedOn()
    const result = await first(w)
    expect(result.kind, result.message).toBe('started')
    expect(w.calls.slice(1)).toEqual([
      'plan_review_start',
      'plan_approve by=configuration',
      'plan_publish',
      `batch ${TRANCHE} codex`
    ])
    expect(result.message).toContain(APPROVED)
    expect(result.message).toContain('task 1 as #101, task 2 as #102')
    expect(result.message).not.toContain('--approve')
  })

  it('with the key off gives the output and the calls of a run with no configuration', async () => {
    const plain = world()
    const today = await first(plain)
    rmSync(join(root, 'runtime'), { recursive: true })
    const off = world({ loadTrustAnchor: () => ({ planning: { autoApprove: false } }) as never })
    expect(await first(off)).toEqual(today)
    expect(off.calls).toEqual(plain.calls)
  })

  it('with a configuration that cannot be read gives today’s output and calls, and names the failed read', async () => {
    const plain = world()
    const today = await first(plain)
    rmSync(join(root, 'runtime'), { recursive: true })
    const unread = world({
      loadTrustAnchor: () => {
        throw new Error('the forge answered 500')
      }
    })
    const result = await first(unread)
    expect(result.kind).toBe(today.kind)
    expect(result.message).toStartWith(today.message)
    expect(result.message).toContain('could not be read')
    expect(result.message).toContain('the forge answered 500')
    expect(unread.calls).toEqual(plain.calls)
  })

  it('reads the key from the default branch’s file, never from the checkout’s own', async () => {
    writeFileSync(join(work, 'vinaya.config.json'), '{"planning":{"autoApprove":true}}')
    const w = world({ loadTrustAnchor: liveTrustAnchor(() => Buffer.from('{}').toString('base64')) })
    const before = process.cwd()
    try {
      process.chdir(work)
      expect((await first(w)).kind).toBe('stopped')
    } finally {
      process.chdir(before)
    }
    expect(approvals(w)).toEqual([])
    expect(w.writes).toEqual([])
  })

  it('stops for a personal false before anything is published, and the approving command then publishes', async () => {
    const file = join(work, 'vinaya.config.local.json')
    writeFileSync(file, '{"planning":{"autoApprove":false}}')
    const w = turnedOn()
    const result = await first(w)
    expect(result.kind, result.message).toBe('stopped')
    expect(result.message).toContain(`the personal file ${file} holds it: it sets planning.autoApprove to false`)
    expect(approvals(w)).toEqual([])
    expect(w.writes).toEqual([])
    expect(batches(w)).toBe(0)
    const approved = await runBuild({ approve: fingerprintOf(result.message) }, w.deps)
    expect(approved.kind, approved.message).toBe('started')
    expect(batches(w)).toBe(1)
  })

  it('publishes nothing after a blocking finding of the review', async () => {
    const w = turnedOn()
    w.answers.reviewFindings = [{ task: 1, question: 2, resolution: 'name a check' }]
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('name a check')
    expect(approvals(w)).toEqual([])
    expect(w.writes).toEqual([])
  })

  it('publishes nothing after a blocking finding of the whole-plan check', async () => {
    const w = turnedOn()
    w.answers.checkFindings = ['task 1: no Surface']
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('task 1: no Surface')
    expect(approvals(w)).toEqual([])
    expect(w.writes).toEqual([])
  })

  it('stops with the reason when the tool refuses the configuration’s approval', async () => {
    const w = turnedOn()
    w.answers.approveRefusal = 'the newest review round did not itself judge this plan'
    const result = await first(w)
    expect(result.kind).toBe('stopped')
    expect(result.message).toContain('vinaya build --approve ')
    expect(result.message).toContain('It did not go on by itself: the newest review round')
    expect(w.writes).toEqual([])
    expect(batches(w)).toBe(0)
  })

  for (const [who, over, reason] of [
    ['a login that is not on the Principal list', stranger, 'Only a configured Principal'],
    ['a dispatched session', dispatched, 'dispatched agent session']
  ] as const) {
    it(`stops ${who} with the plan’s summary and the reason`, async () => {
      const w = turnedOn(over)
      const result = await first(w)
      expect(result.kind).toBe('stopped')
      expect(result.message).toContain('Nothing is published yet.')
      expect(result.message).toContain(`vinaya build --approve ${fingerprintOf(result.message)}`)
      expect(result.message).toContain(reason)
      expect(approvals(w)).toEqual([])
      expect(w.writes).toEqual([])
    })

    it(`stops ${who} on a published plan with no batch, starting none`, async () => {
      const w = world()
      const fingerprint = fingerprintOf((await first(w)).message)
      w.answers.batchError = 'no capacity'
      await runBuild({ approve: fingerprint }, w.deps)
      w.calls.length = 0
      const result = await runBuild({ document: FILE, agent: 'codex' }, { ...w.deps, loadTrustAnchor: on, ...over })
      expect(result.kind).toBe('stopped')
      expect(result.message).toContain('Its batch has not started')
      expect(result.message).toContain(reason)
      expect(batches(w)).toBe(0)
    })
  }

  it('continues a failed publication with the same command, writing each Issue once', async () => {
    const w = turnedOn()
    w.answers.publishError = 'the forge could not be reached'
    const failed = await first(w)
    expect(failed.kind).toBe('refused')
    expect(failed.message).toContain(APPROVED)
    expect(failed.message).toContain(`run \`${again}\` again`)
    expect(batches(w)).toBe(0)
    w.answers.publishError = null
    const resumed = await first(w)
    expect(resumed.kind, resumed.message).toBe('started')
    expect(resumed.message).toContain(APPROVED)
    expect(w.writes).toEqual([1, 2])
    expect(batches(w)).toBe(1)
    expect(approvals(w)).toHaveLength(1)
  })

  it('continues a failed batch start with the same command', async () => {
    const w = turnedOn()
    w.answers.batchError = 'no capacity'
    const failed = await first(w)
    expect(failed.kind).toBe('refused')
    expect(failed.message).toContain(`run \`${again}\` again`)
    expect(failed.message).not.toContain('--approve')
    w.answers.batchError = null
    expect((await first(w)).kind).toBe('started')
    expect(w.writes).toEqual([1, 2])
    expect(w.calls.filter((call) => call === 'plan_publish')).toHaveLength(1)
  })

  it('continues a run that stopped after the approval was stored', async () => {
    const w = turnedOn()
    const planner = w.deps.planner
    let stops = 1
    w.deps.planner = (cwd, agent) => {
      const seat = planner(cwd, agent)
      return {
        ...seat,
        call: async (tool, args) => {
          if (tool === 'plan_publish' && stops-- > 0) throw new Error('interrupted')
          return seat.call(tool, args)
        }
      }
    }
    expect((await first(w)).kind).toBe('refused')
    expect((await first(w)).kind).toBe('started')
    expect(approvals(w)).toHaveLength(1)
    expect(w.judged).toHaveLength(1)
    expect(w.writes).toEqual([1, 2])
    expect(batches(w)).toBe(1)
  })

  it('finds a batch that started before the command could record it, and does not start another', async () => {
    const w = turnedOn()
    await first(w)
    const path = join(root, 'runtime', 'build', `${TRANCHE}.json`)
    const { batch: _lost, ...record } = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify(record))
    const result = await runBuild(
      { document: FILE, agent: 'codex' },
      { ...w.deps, startBatch: async () => ({ pid: 4242, logFile: null, started: false }) }
    )
    expect(result.message).toContain('Its batch was already running')
    expect(w.records).toEqual([[TRANCHE, null]])
    expect(batches(w)).toBe(1)
    expect(w.writes).toEqual([1, 2])
  })

  it('publishes a plan the Principal approved through the tools as the Principal’s', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w)).message)
    await w.deps.planner(work, 'codex').call('plan_approve', { tranche: TRANCHE, fingerprint })
    w.calls.length = 0
    const result = await runBuild({ document: FILE, agent: 'codex' }, { ...w.deps, loadTrustAnchor: on })
    expect(result.kind, result.message).toBe('started')
    expect(result.message).toContain('The Principal approved the plan')
    expect(result.message).not.toContain('configuration approved')
    expect(w.calls).toEqual(['plan_publish', `batch ${TRANCHE} codex`])
  })

  it('reports as the Principal’s an earlier approval that applies again after a new review', async () => {
    const w = world()
    const fingerprint = fingerprintOf((await first(w)).message)
    const original = w.plan.draft as PlanDraft
    const seat = w.deps.planner(work, 'codex')
    await seat.call('plan_approve', { tranche: TRANCHE, fingerprint })
    w.plan.draft = { ...original, tasks: original.tasks.map((t) => ({ ...t, body: `${t.body}\nrevised` })) }
    await seat.call('plan_review_start', { tranche: TRANCHE })
    w.plan.draft = original
    const result = await runBuild({ document: FILE, agent: 'codex' }, { ...w.deps, loadTrustAnchor: on })
    expect(result.kind, result.message).toBe('started')
    expect(result.message).toContain('The Principal approved the plan')
    expect(result.message).not.toContain('configuration approved')
    expect(result.message).not.toContain('undefined')
  })

  it('goes on for a plan that waited when the key is turned on, with no second review round', async () => {
    const w = world()
    await first(w)
    const result = await runBuild({ document: FILE, agent: 'codex' }, { ...w.deps, loadTrustAnchor: on })
    expect(result.kind, result.message).toBe('started')
    expect(w.judged).toHaveLength(1)
  })

  it('starts nothing on a further run once the batch started', async () => {
    const w = turnedOn()
    await first(w)
    const second = await first(w)
    const third = await first(w)
    expect(third).toEqual(second)
    expect(third.kind).toBe('stopped')
    expect(third.message).toContain(`vinaya batch status ${TRANCHE}`)
    expect(batches(w)).toBe(1)
    expect(w.writes).toEqual([1, 2])
  })
})

/** Pushes one commit to the remote's `main` from a second clone, writing `files`. */
function advanceRemote(files: Record<string, string>): string {
  const other = join(root, 'other')
  if (!existsSync(other)) git(root, 'clone', join(root, 'origin.git'), other)
  for (const [path, text] of Object.entries(files)) writeFileSync(join(other, path), text)
  git(other, 'add', '.')
  git(other, 'commit', '-m', 'merged meanwhile')
  git(other, 'push', 'origin', 'main')
  return git(other, 'rev-parse', 'HEAD')
}

/** Runs `during` while the stand-in plan review runs. */
function whileReviewing(w: World, during: () => void): void {
  const planner = w.deps.planner
  w.deps.planner = (cwd, agent) => {
    const seat = planner(cwd, agent)
    return {
      ...seat,
      call: async (tool, args) => {
        const answer = await seat.call(tool, args)
        if (tool === 'plan_review_start') during()
        return answer
      }
    }
  }
}

const autoApproveOn = () => ({ planning: { autoApprove: true } }) as never
const headOf = () => git(work, 'rev-parse', 'HEAD')
const NEW_FILE = { 'new.ts': 'export const two = 2\n' }

describe('the default branch moved during the review', () => {
  it('with the key on: moves to the new tip, writes each Issue once, starts one batch and names both commits', async () => {
    const printed: string[] = []
    const loadedAt: string[] = []
    const w = world({
      loadTrustAnchor: autoApproveOn,
      out: (line) => printed.push(line),
      loadBatch: async () => loadedAt.push(headOf())
    })
    const old = headOf()
    let tip = ''
    whileReviewing(w, () => {
      tip = advanceRemote(NEW_FILE)
    })
    const result = await first(w)
    expect(result.kind, result.message).toBe('started')
    expect(headOf()).toBe(tip)
    expect(loadedAt).toEqual([old])
    expect(w.writes).toEqual([1, 2])
    expect(w.calls.filter((call) => call.startsWith('batch'))).toHaveLength(1)
    expect(printed.filter((line) => line.includes(old) && line.includes(tip))).toHaveLength(1)
    const draft = w.plan.draft as PlanDraft
    expect(draft.revision).toBe(old)
    const record = JSON.parse(readFileSync(join(root, 'runtime', 'build', `${TRANCHE}.json`), 'utf8'))
    const unpublished = { ...draft, tasks: draft.tasks.map((t) => ({ ...t, issue: null })) }
    expect(record.fingerprint).toBe(draftFingerprint(unpublished))
    expect(w.calls.filter((call) => call === 'plan_review_start')).toHaveLength(1)
  })

  it('with the key on: keeps the document’s own uncommitted text across the move', async () => {
    const w = world({ loadTrustAnchor: autoApproveOn })
    const text = `${DOCUMENT}- One more item.\n`
    writeFileSync(join(work, FILE), text)
    let tip = ''
    whileReviewing(w, () => {
      tip = advanceRemote(NEW_FILE)
    })
    const result = await first(w)
    expect(result.kind, result.message).toBe('started')
    expect(headOf()).toBe(tip)
    expect(readFileSync(join(work, FILE), 'utf8')).toBe(text)
  })

  const mine = (path: string) => () => writeFileSync(join(work, path), 'mine\n')
  const unmovable: [string, () => void, Record<string, string>, string][] = [
    ['a checkout on another branch', () => git(work, 'checkout', '-b', 'side'), NEW_FILE, 'on the branch `side`'],
    ['a detached checkout', () => git(work, 'checkout', '--detach'), NEW_FILE, 'detached HEAD'],
    ['an uncommitted change to a tracked file', mine('code.ts'), NEW_FILE, 'uncommitted changes to tracked files'],
    [
      'a commit of its own',
      () => {
        mine('code.ts')()
        git(work, 'commit', '-am', 'own')
      },
      NEW_FILE,
      'holds a commit that `main` does not'
    ],
    ['an untracked file in the way', mine('new.ts'), NEW_FILE, 'untracked working tree files would be overwritten'],
    [
      'an ignored file in the way',
      () => {
        writeFileSync(join(work, '.git', 'info', 'exclude'), 'new.ts\n')
        mine('new.ts')()
      },
      NEW_FILE,
      'git refused the fast-forward'
    ],
    [
      'new commits that touch the document',
      () => {},
      { [FILE]: `${DOCUMENT}- Merged item.\n` },
      `the new commits touch the document ${FILE}`
    ]
  ]
  const contents = () =>
    ['code.ts', 'new.ts', FILE].map((path) =>
      existsSync(join(work, path)) ? readFileSync(join(work, path), 'utf8') : null
    )

  for (const [what, prepare, files, reason] of unmovable) {
    it(`leaves ${what} as it was, publishes nothing and names the reason`, async () => {
      const w = world({ loadTrustAnchor: autoApproveOn })
      const state = () => JSON.stringify({ head: headOf(), files: contents() })
      let before = ''
      whileReviewing(w, () => {
        advanceRemote(files)
        prepare()
        before = state()
      })
      const result = await first(w)
      expect(result.kind).toBe('refused')
      expect(result.message).toContain(reason)
      expect(state()).toBe(before)
      expect(w.writes).toEqual([])
      expect(w.calls.some((call) => call === 'plan_publish' || call.startsWith('batch'))).toBe(false)
    })
  }

  it('leaves the checkout unmoved for a login that is not on the Principal list', async () => {
    const w = world({ loadTrustAnchor: autoApproveOn, readActor: async () => 'someone' })
    const old = headOf()
    whileReviewing(w, () => advanceRemote(NEW_FILE))
    const result = await first(w)
    expect(result.message).toContain('Only a configured Principal')
    expect(headOf()).toBe(old)
    expect(w.writes).toEqual([])
  })

  for (const [how, approveKey] of [
    ['with the key off', () => null],
    ['with --approve and the key on', autoApproveOn]
  ] as const) {
    it(`refuses as today ${how}, and never moves the checkout`, async () => {
      const w = world()
      const old = headOf()
      let tip = ''
      whileReviewing(w, () => {
        tip = advanceRemote(NEW_FILE)
      })
      const fingerprint = fingerprintOf((await first(w)).message)
      const result = await runBuild({ approve: fingerprint }, { ...w.deps, loadTrustAnchor: approveKey })
      expect(result).toEqual({
        kind: 'refused',
        message: `This checkout is at ${old}, and the remote default branch \`main\` is at ${tip}: the plan is read from the code here, so bring the checkout to that commit, then run the command again.`
      })
      expect(headOf()).toBe(old)
      expect(w.writes).toEqual([])
    })
  }
})

describe('the plan held against the new tip', () => {
  it('starts the tool server that publishes after the move, with the new tip in the working tree', async () => {
    const w = world({ loadTrustAnchor: autoApproveOn })
    const published: { head: string; file: boolean }[] = []
    const planner = w.deps.planner
    w.deps.planner = (cwd, agent) => {
      const started = { head: headOf(), file: existsSync(join(work, 'new.ts')) }
      const seat = planner(cwd, agent)
      return {
        ...seat,
        call: (tool, args) => {
          if (tool === 'plan_publish') published.push(started)
          return seat.call(tool, args)
        }
      }
    }
    let tip = ''
    whileReviewing(w, () => {
      tip = advanceRemote(NEW_FILE)
    })
    expect((await first(w)).kind).toBe('started')
    expect(published).toEqual([{ head: tip, file: true }])
  })

  it('names the premise the new commits took away, writes no Issue and starts no batch', async () => {
    const w = world({ loadTrustAnchor: autoApproveOn })
    const premise = '`code.ts` contains `export const one = 1`'
    const dispatch = w.deps.dispatch
    w.deps.dispatch = async (...args) => {
      const handle = await dispatch(...args)
      const draft = w.plan.draft as PlanDraft
      w.plan.draft = {
        ...draft,
        tasks: draft.tasks.map((t) => ({ ...t, body: `${t.body}\n\n## Premises\n\n- ${premise}\n` }))
      }
      return handle
    }
    const planner = w.deps.planner
    w.deps.planner = (cwd, agent) => {
      const seat = planner(cwd, agent)
      return {
        ...seat,
        call: async (tool, args) => {
          if (tool !== 'plan_publish') return seat.call(tool, args)
          const findings = (w.plan.draft as PlanDraft).tasks.flatMap(
            (t) => checkIssuePremises(t.body, (path) => readCheckoutFile(path, work)).errors
          )
          return findings.length > 0 ? { ok: false, message: findings[0] as string, findings } : seat.call(tool, args)
        }
      }
    }
    whileReviewing(w, () => advanceRemote({ 'code.ts': 'export const three = 3\n' }))
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('export const one = 1')
    expect(result.message).toContain('issue-validation Premises')
    expect(w.writes).toEqual([])
    expect(w.calls.some((call) => call.startsWith('batch'))).toBe(false)
  })
})

describe('build corrects its own plan', () => {
  const on = () => ({ planning: { autoApprove: true } }) as never
  const turnedOn = (over: Partial<BuildDeps> = {}) => world({ loadTrustAnchor: on, ...over })
  const finding = { task: 1, question: 2, resolution: 'name a check' }
  const recordOf = (tranche = TRANCHE) =>
    JSON.parse(readFileSync(join(root, 'runtime', 'build', `${tranche}.json`), 'utf8'))
  const rounds = (w: World) => w.calls.filter((call) => call === 'plan_review_start').length
  const revisions = (w: World) => planners(w) - 1

  /** After the planning dispatch, each further one is a revision: `revise` changes the stored draft and the answers. */
  function revising(w: World, revise: (n: number) => void | 'unchanged' | 'interrupted') {
    const dispatch = w.deps.dispatch
    let n = -1
    w.deps.dispatch = async (...args) => {
      n++
      if (n === 0) return dispatch(...args)
      w.calls.push(`dispatch revision withheld=${args[3].plannerSeat?.withheldTools.join(',')}`)
      w.prompts.push(args[2])
      const effect = revise(n)
      if (effect === 'interrupted') return { failureReason: 'killed' } as never
      if (effect !== 'unchanged') {
        const { scopeDocument: _dropped, ...draft } = w.plan.draft as PlanDraft
        w.plan.draft = { ...draft, tasks: draft.tasks.map((t) => ({ ...t, body: `${t.body}\nrevision ${n}` })) }
      }
      return { failureReason: undefined } as never
    }
  }

  it('revises after a blocked round and publishes once a round approves, printing each round', async () => {
    const printed: string[] = []
    const w = turnedOn({ out: (line) => printed.push(line) })
    w.answers.reviewFindings = [finding]
    revising(w, () => {
      w.answers.reviewFindings = []
    })
    const result = await first(w)
    expect(result.kind, result.message).toBe('started')
    expect(w.calls).toEqual([
      'dispatch planner codex withheld=plan_approve,plan_publish',
      'plan_review_start',
      'dispatch revision withheld=plan_approve,plan_publish',
      'plan_review_start',
      'plan_approve by=configuration',
      'plan_publish',
      `batch ${TRANCHE} codex`
    ])
    expect(w.prompts[1]).toContain('task 1, question 2: name a check')
    expect(w.prompts[1]).toContain('Feat(app): Write the file')
    expect(w.prompts[1]).toContain(DOCUMENT)
    expect(w.judged).toEqual([DOCUMENT, DOCUMENT])
    expect(printed).toContain(`Plan review round 1 of \`${TRANCHE}\`: 1 finding, not approved.`)
    expect(printed).toContain(`The Planner revises the plan \`${TRANCHE}\` on codex.`)
    expect(printed).toContain(`Plan review round 2 of \`${TRANCHE}\`: 0 findings, approved.`)
  })

  it('stops once the limit of rounds is used up and prints the findings that are left', async () => {
    const w = turnedOn()
    w.answers.reviewFindings = [finding]
    revising(w, () => {})
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('- task 1, question 2: name a check')
    expect(rounds(w)).toBe(3)
    expect(revisions(w)).toBe(2)
    expect(w.writes).toEqual([])
  })

  it('says so and reviews nothing when the Planner leaves the plan unchanged', async () => {
    const w = turnedOn()
    w.answers.reviewFindings = [finding]
    revising(w, () => 'unchanged')
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(`left the plan \`${TRANCHE}\` unchanged`)
    expect(rounds(w)).toBe(1)
    expect(revisions(w)).toBe(1)
    expect(recordOf().revising).toBeUndefined()
  })

  it('continues an interrupted revision with the same command', async () => {
    const w = turnedOn()
    w.answers.reviewFindings = [finding]
    revising(w, (n) => {
      if (n === 1) {
        // Cut short after it stored part of its work.
        const draft = w.plan.draft as PlanDraft
        w.plan.draft = { ...draft, tasks: draft.tasks.map((t) => ({ ...t, body: `${t.body}\nhalf` })) }
        return 'interrupted'
      }
      w.answers.reviewFindings = []
    })
    expect((await first(w)).message).toContain('The Planner dispatch on codex failed')
    expect(recordOf().revising.findings).toEqual(['- task 1, question 2: name a check'])
    const result = await first(w)
    expect(result.kind, result.message).toBe('started')
    expect(revisions(w)).toBe(2)
    expect(rounds(w)).toBe(2)
  })

  it('stops on a finding that needs a person, prints it and revises nothing', async () => {
    const w = turnedOn()
    w.answers.reviewFindings = [{ ...finding, needsPerson: true }]
    revising(w, () => {})
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('name a check (a person must decide this)')
    expect(revisions(w)).toBe(0)
    expect((await first(w)).message).toContain('a person must decide this')
    expect(rounds(w)).toBe(1)
  })

  it('corrects a finding of the whole-plan check and counts it against the limit', async () => {
    const w = turnedOn()
    w.answers.checkFindings = ['task 1: no Surface']
    revising(w, (n) => {
      if (n === 1) {
        w.answers.checkFindings = []
        w.answers.reviewFindings = [finding]
      }
    })
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(w.prompts[1]).toContain('task 1: no Surface')
    // Three rounds are allowed, and the check's correction used one of the corrections.
    expect(revisions(w)).toBe(2)
    expect(rounds(w)).toBe(2)
    expect(recordOf().checkCorrections).toBe(1)
  })

  it('stops correcting the whole-plan check at the limit', async () => {
    const w = turnedOn()
    w.answers.checkFindings = ['task 1: no Surface']
    revising(w, () => {})
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('task 1: no Surface')
    expect(revisions(w)).toBe(3)
    expect(rounds(w)).toBe(0)
  })

  it('revises nothing with the key off or for a stranger', async () => {
    for (const over of [{}, { loadTrustAnchor: on, readActor: async () => 'someone' }]) {
      const w = world(over)
      w.answers.reviewFindings = [finding]
      const result = await first(w)
      expect(result.kind).toBe('refused')
      expect(planners(w)).toBe(1)
      rmSync(join(root, 'runtime'), { recursive: true })
    }
  })

  const missingLabel = 'task 1 uses label tier:1, which does not exist'

  async function refusedPublication(w: World, wroteIssue = false) {
    w.answers.publishError = 'label tier:1 was not found'
    w.answers.writeBeforeRefusal = wroteIssue
    expect((await first(w)).message).toContain(w.answers.publishError)
    expect(recordOf().publishing).toBe(true)
    w.answers.publishError = null
    w.answers.checkFindings = [missingLabel]
  }

  it('corrects a configuration-approved plan after a publication that wrote no Issue', async () => {
    const w = turnedOn()
    revising(w, () => {
      w.answers.checkFindings = []
    })
    await refusedPublication(w)
    expect(w.writes).toEqual([])
    w.calls.length = 0
    const result = await first(w)
    expect(result.kind, result.message).toBe('started')
    expect(w.calls).toEqual([
      'dispatch revision withheld=plan_approve,plan_publish',
      'plan_review_start',
      'plan_approve by=configuration',
      'plan_publish',
      `batch ${TRANCHE} codex`
    ])
    expect(w.prompts[1]).toContain(missingLabel)
    expect(w.writes).toEqual([1, 2])
  })

  it('refuses another build during publication and can correct after publication stops', async () => {
    const w = turnedOn()
    const startSeat = w.deps.planner
    const entered = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    let pause = true
    w.deps.planner = (...args) => {
      const seat = startSeat(...args)
      return {
        ...seat,
        call: async (tool, input) => {
          if (tool === 'plan_publish' && pause) {
            pause = false
            entered.resolve()
            await finish.promise
          }
          return seat.call(tool, input)
        }
      }
    }
    revising(w, () => {
      w.answers.checkFindings = []
    })
    w.answers.publishError = 'label was missing'
    w.answers.writeBeforeRefusal = false
    const publishing = first(w)
    await entered.promise
    w.answers.checkFindings = [missingLabel]
    try {
      const competing = await first(w)
      expect(competing.kind).toBe('refused')
      expect(competing.message).toContain('already running')
      expect(w.records).toEqual([])
      expect(revisions(w)).toBe(0)
    } finally {
      finish.resolve()
    }
    expect((await publishing).kind).toBe('refused')
    w.answers.publishError = null
    expect((await first(w)).kind).toBe('started')
    expect(revisions(w)).toBe(1)
    expect(w.writes).toEqual([1, 2])
  })

  it('keeps the approval message with the key off after a publication that wrote no Issue', async () => {
    const w = turnedOn()
    await refusedPublication(w)
    let reads = 0
    w.deps.loadTrustAnchor = () => {
      reads++
      return null
    }
    w.answers.checkError = 'the check should not run'
    w.calls.length = 0
    const result = await first(w)
    expect(result).toEqual({
      kind: 'stopped',
      message: `The plan \`${TRANCHE}\` is approved and not fully published yet. To finish, run:\n  vinaya build --approve ${recordOf().fingerprint}`
    })
    expect(w.calls).toEqual([])
    expect(reads).toBe(1)
  })

  it('never revises a plan with a recorded Issue number', async () => {
    const w = turnedOn()
    await refusedPublication(w, true)
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(missingLabel)
    expect(revisions(w)).toBe(0)
    expect(w.writes).toEqual([1])
  })

  it('never revises a plan with an Issue only the code host knows about', async () => {
    const w = turnedOn()
    await refusedPublication(w)
    w.deps.trancheHasIssues = async () => true
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(missingLabel)
    expect(revisions(w)).toBe(0)
    expect(w.writes).toEqual([])
  })

  it('never revises a plan when the Issue read fails', async () => {
    const w = turnedOn()
    await refusedPublication(w)
    w.deps.trancheHasIssues = async () => {
      throw new Error('Issue lookup timed out')
    }
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('Issue lookup timed out')
    expect(revisions(w)).toBe(0)
  })

  it('never revises a plan the Principal approved', async () => {
    const w = world()
    await first(w)
    const seat = w.deps.planner(work, 'codex')
    await seat.call('plan_approve', { tranche: TRANCHE })
    seat.close()
    w.deps.loadTrustAnchor = on
    w.answers.checkFindings = [missingLabel]
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(missingLabel)
    expect(revisions(w)).toBe(0)
    expect(w.writes).toEqual([])
  })

  for (const protection of ['Principal approval', 'forge-only Issue', 'unreadable Issue list']) {
    it(`never rebinds a stored draft with ${protection}`, async () => {
      const w = turnedOn()
      await refusedPublication(w)
      const original = { ...(w.plan.draft as PlanDraft), reviewQuestionVersion: 'earlier-version' }
      w.plan.draft = original
      if (protection === 'Principal approval') {
        const seat = w.deps.planner(work, 'codex')
        await seat.call('plan_approve', { tranche: TRANCHE })
        seat.close()
      } else {
        w.deps.trancheHasIssues = async () => {
          if (protection === 'unreadable Issue list') throw new Error('Issue lookup timed out')
          return true
        }
      }
      const result = await first(w)
      expect(result.kind).toBe('refused')
      expect(result.message).toContain(protection === 'unreadable Issue list' ? 'Issue lookup timed out' : missingLabel)
      expect(w.plan.draft).toBe(original)
      expect(revisions(w)).toBe(0)
      expect(w.writes).toEqual([])
    })
  }

  it('never revises a plan after a check that could not run', async () => {
    const w = turnedOn()
    await refusedPublication(w)
    w.answers.checkError = 'Could not read repository label tier:1: forge read timed out'
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('could not run')
    expect(result.message).toContain(w.answers.checkError)
    expect(result.message).not.toContain('blocking finding')
    expect(result.message).not.toContain('Revise the stored plan')
    expect(revisions(w)).toBe(0)
  })

  it('rechecks before resuming an interrupted correction after publication was refused', async () => {
    const w = turnedOn()
    revising(w, (n) => {
      if (n === 1) return 'interrupted'
      w.answers.checkFindings = []
    })
    await refusedPublication(w)
    expect((await first(w)).message).toContain('The Planner dispatch on codex failed')
    expect(recordOf().checkCorrections).toBe(1)
    w.answers.checkError = 'label lookup timed out'
    expect((await first(w)).message).toContain('label lookup timed out')
    expect(revisions(w)).toBe(1)
    w.answers.checkError = null
    const resumed = await first(w)
    expect(resumed.kind, resumed.message).toBe('started')
    expect(revisions(w)).toBe(2)
    expect(rounds(w)).toBe(2)
    expect(recordOf().checkCorrections).toBe(1)
    expect(w.writes).toEqual([1, 2])
  })

  for (const changed of [false, true]) {
    it(`continues a clean plan after an interrupted correction ${changed ? 'changed the draft' : 'left the draft intact'}`, async () => {
      const w = turnedOn()
      revising(w, () => {
        if (changed) {
          const draft = w.plan.draft as PlanDraft
          w.plan.draft = { ...draft, tasks: draft.tasks.map((task) => ({ ...task, labels: ['vinaya/tier:1'] })) }
        }
        return 'interrupted'
      })
      await refusedPublication(w)
      expect((await first(w)).message).toContain('The Planner dispatch on codex failed')
      w.answers.checkFindings = []
      const result = await first(w)
      expect(result.kind, result.message).toBe('started')
      expect(revisions(w)).toBe(1)
      expect(rounds(w)).toBe(changed ? 2 : 1)
      expect(recordOf().revising).toBeUndefined()
      expect(w.writes).toEqual([1, 2])
    })
  }
})

const TEMPLATE_FILE = join(import.meta.dir, '..', '..', '..', 'artifacts', 'templates', 'issue-rationale-template.md')
const COMPLETE = 'the complete form every task body of the plan is written in'
const REPAIR = 'lets the Planner correct'
const BY_HAND = 'To have the stored plan corrected, '
const REFUSED = 'task 1: no Surface'

describe('the Planner gets the task form', () => {
  const template = readFileSync(TEMPLATE_FILE, 'utf8')

  it('holds the whole template, word for word, in the first prompt and in the correction prompt', async () => {
    const w = world()
    w.answers.checkFindings = [REFUSED]
    await first(w)
    await first(w)
    expect(w.prompts).toHaveLength(2)
    for (const prompt of w.prompts) {
      expect(prompt).toContain(template)
      expect(prompt).toContain(COMPLETE)
      expect(prompt).toContain('no other file of the package is needed')
    }
  })

  it('refuses before a Planner starts when the template cannot be read', async () => {
    const w = world({
      taskTemplate: () => {
        throw new Error('ENOENT')
      }
    })
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('could not be read, so no Planner starts: ENOENT')
    expect(planners(w)).toBe(0)
    expect(existsSync(join(root, 'runtime', 'build', `${TRANCHE}.json`))).toBe(false)
  })
})

describe('a second run corrects a refused plan', () => {
  const on = () => ({ planning: { autoApprove: true } }) as never
  const recordPath = () => join(root, 'runtime', 'build', `${TRANCHE}.json`)
  const recordOf = () => JSON.parse(readFileSync(recordPath(), 'utf8'))
  const CHANGED = `${DOCUMENT}- One more item.\n`
  const changeDocument = () => writeFileSync(join(work, FILE), CHANGED)

  /** A plan the first run left refused by its whole-plan check; `effect` is what each later Planner does. */
  async function refused(over: Partial<BuildDeps> = {}) {
    const w = world(over)
    w.answers.checkFindings = [REFUSED]
    const result = await first(w)
    const effect: { run: () => 'fail' | undefined } = {
      run: () => {
        store('corrected')
        w.answers.checkFindings = []
        return undefined
      }
    }
    /** What a Planner stores: the plan without the bound document, with `note` in each task. */
    function store(note: string) {
      const { scopeDocument: _dropped, ...draft } = w.plan.draft as PlanDraft
      w.plan.draft = { ...draft, tasks: draft.tasks.map((t) => ({ ...t, body: `${t.body}\n${note}` })) }
    }
    const dispatch = w.deps.dispatch
    let started = false
    w.deps.dispatch = async (...args) => {
      if (!started && planners(w) === 0) return dispatch(...args)
      started = true
      w.calls.push('dispatch correction')
      w.prompts.push(args[2])
      return { failureReason: effect.run() === 'fail' ? 'timeout' : undefined } as never
    }
    return { w, result, effect, store }
  }

  it('with automatic approval off: one correction with the findings, and on to the review', async () => {
    const { w, result } = await refused()
    expect(result.message).toContain(REPAIR)
    expect(result.message).toContain(REFUSED)
    expect(planners(w)).toBe(1)
    const again = await first(w)
    expect(again.kind, again.message).toBe('stopped')
    expect(again.message).toContain('Fingerprint:')
    expect(planners(w)).toBe(2)
    expect(w.prompts[1]).toContain(`- ${REFUSED}`)
    expect(w.calls.filter((call) => call === 'plan_review_start')).toHaveLength(1)
    expect(recordOf().checkCorrections).toBe(1)
  })

  it('stops with the findings, and one Planner, when the check still refuses', async () => {
    const { w, effect, store } = await refused()
    effect.run = () => {
      store('still wrong')
      return undefined
    }
    const again = await first(w)
    expect(again.kind).toBe('refused')
    expect(again.message).toContain(REFUSED)
    expect(again.message).toContain(REPAIR)
    expect(planners(w)).toBe(2)
  })

  it('corrects with the correction limit used up', async () => {
    const { w } = await refused()
    writeFileSync(recordPath(), JSON.stringify({ ...recordOf(), checkCorrections: 3 }))
    w.deps.loadTrustAnchor = on
    const again = await first(w)
    expect(again.kind, again.message).toBe('started')
    expect(planners(w)).toBe(2)
    expect(recordOf().checkCorrections).toBe(4)
  })

  it('starts no correction on the first run with automatic approval off', async () => {
    const { w, result } = await refused()
    expect(result.kind).toBe('refused')
    expect(planners(w)).toBe(1)
  })

  it('counts a correction once when a restart finds it interrupted', async () => {
    const { w, effect } = await refused()
    const fix = effect.run
    effect.run = () => 'fail'
    await first(w)
    expect(recordOf().revising.source).toBe('check')
    effect.run = fix
    expect((await first(w)).kind).toBe('stopped')
    expect(recordOf().checkCorrections).toBe(1)
    expect(recordOf().revising).toBeUndefined()
  })

  it('corrects a changed document, binding its new text to the corrected plan', async () => {
    const { w } = await refused()
    changeDocument()
    const again = await first(w)
    expect(again.kind, again.message).toBe('stopped')
    expect(planners(w)).toBe(2)
    expect(w.prompts[1]).toContain('- One more item.')
    expect(w.plan.draft?.scopeDocument).toBe(CHANGED)
    expect(w.judged).toEqual([CHANGED])
    expect(recordOf().sha256).toBe(createHash('sha256').update(CHANGED).digest('hex'))
  })

  it('leaves the old plan, text and hash when the Planner fails, and corrects again next time', async () => {
    const { w, effect } = await refused()
    const { sha256 } = recordOf()
    const draft = w.plan.draft
    const fix = effect.run
    effect.run = () => 'fail'
    changeDocument()
    expect((await first(w)).message).toContain('The Planner dispatch on codex failed')
    expect(w.plan.draft).toEqual(draft as PlanDraft)
    expect(w.plan.draft?.scopeDocument).toBe(DOCUMENT)
    expect(recordOf().sha256).toBe(sha256)
    effect.run = fix
    const again = await first(w)
    expect(again.kind, again.message).toBe('stopped')
    expect(planners(w)).toBe(3)
    expect(recordOf().checkCorrections).toBe(1)
  })

  it('binds the new text on the next run when the Planner was cut off after storing the corrected plan', async () => {
    const { w, effect } = await refused()
    const fix = effect.run
    effect.run = () => {
      fix()
      return 'fail'
    }
    changeDocument()
    expect((await first(w)).kind).toBe('refused')
    const again = await first(w)
    expect(again.kind, again.message).toBe('stopped')
    expect(planners(w)).toBe(2)
    expect(w.judged).toEqual([CHANGED])
  })

  it('says a Planner that changed nothing can be asked again, and keeps the old hash', async () => {
    const { w, effect } = await refused()
    const { sha256 } = recordOf()
    effect.run = () => undefined
    changeDocument()
    const again = await first(w)
    expect(again.kind).toBe('refused')
    expect(again.message).toContain('unchanged')
    expect(again.message).toContain(REFUSED)
    expect(again.message).toContain(REPAIR)
    expect(recordOf().sha256).toBe(sha256)
    expect(w.plan.draft?.scopeDocument).toBe(DOCUMENT)
  })

  for (const passes of [false, true]) {
    it(`takes a new revision alone as ${passes ? 'a correction when the check then passes' : 'no correction while the check refuses'}`, async () => {
      const { w, effect } = await refused()
      const { sha256 } = recordOf()
      writeFileSync(join(work, 'code.ts'), 'export const one = 2\n')
      git(work, 'commit', '-am', 'moved')
      git(work, 'push', 'origin', 'main')
      effect.run = () => {
        const { scopeDocument: _dropped, ...draft } = w.plan.draft as PlanDraft
        w.plan.draft = { ...draft, revision: git(work, 'rev-parse', 'HEAD') }
        if (passes) w.answers.checkFindings = []
        return undefined
      }
      changeDocument()
      const again = await first(w)
      expect(again.kind, again.message).toBe(passes ? 'stopped' : 'refused')
      expect(again.message.includes('unchanged')).toBe(!passes)
      expect(recordOf().sha256 === sha256).toBe(!passes)
      expect(w.judged).toEqual(passes ? [CHANGED] : [])
    })
  }

  it('names the current tip to the Planner, and is refused on another commit', async () => {
    const { w } = await refused()
    writeFileSync(join(work, 'code.ts'), 'export const one = 2\n')
    git(work, 'commit', '-am', 'moved')
    const moved = await first(w)
    expect(moved.kind).toBe('refused')
    expect(moved.message).toContain('the remote default branch')
    expect(planners(w)).toBe(1)
    git(work, 'push', 'origin', 'main')
    await first(w)
    expect(planners(w)).toBe(2)
    expect(w.prompts[1]).toContain(`with revision \`${git(work, 'rev-parse', 'HEAD')}\`, the current tip`)
  })

  for (const protection of ['a passing check', 'a review round', 'a Principal approval', 'Issues']) {
    it(`starts no Planner on a changed document for a plan with ${protection}`, async () => {
      const w = world()
      w.answers.checkFindings = protection === 'a passing check' || protection === 'a review round' ? [] : [REFUSED]
      if (protection === 'a passing check') {
        // Refused by no check and judged by no round: the review itself could not run.
        w.answers.reviewError = 'the reviewer did not start'
      }
      await first(w)
      if (protection === 'a review round') w.answers.checkFindings = [REFUSED]
      if (protection === 'a Principal approval') {
        const seat = w.deps.planner(work, 'codex')
        await seat.call('plan_approve', { tranche: TRANCHE })
        seat.close()
      }
      if (protection === 'Issues') w.deps.trancheHasIssues = async () => true
      changeDocument()
      const again = await first(w)
      expect(again.kind).toBe('refused')
      expect(again.message).toContain('changed since the plan')
      expect(planners(w)).toBe(1)
    })
  }

  it('gives the advice for a hand correction on a stop a second run cannot correct', async () => {
    const w = world()
    w.answers.reviewFindings = [{ task: 1, question: 2, resolution: 'name a check' }]
    const reviewed = await first(w)
    expect(reviewed.message).toContain('name a check')
    expect(reviewed.message).toContain(BY_HAND)
    expect(reviewed.message).toContain('save the document under another file name')
    expect(reviewed.message).not.toContain(REPAIR)
    w.answers.checkFindings = [REFUSED]
    const checked = await first(w)
    expect(checked.message).toContain(REFUSED)
    expect(checked.message).toContain(BY_HAND)
    expect(checked.message).not.toContain(REPAIR)
    expect(planners(w)).toBe(1)
  })
})

describe('a document with a long file name', () => {
  const LONG = 'docs/export-every-list-a-reader-has-ever-made.md'
  const NAME = buildTrancheName(LONG)
  const build = (w: World, document = LONG) => runBuild({ document, agent: 'codex' }, w.deps)

  it('is shortened before the version suffix to fit the label', () => {
    expect(NAME).toBe('export-every-list-a-reader-has-e-v1')
    expect(`vinaya/tranche:${NAME}`.length).toBeLessThanOrEqual(50)
    expect(buildTrancheName('export-every-list-a-reader-has-ever-made-v12.md')).toBe(
      'export-every-list-a-reader-has-v12'
    )
    expect(() => buildTrancheName(`a-v${'1'.repeat(40)}.md`)).toThrow('50 characters')
  })

  it('is planned under the shortened name, which is printed', async () => {
    const printed: string[] = []
    const w = world({ out: (line) => printed.push(line) })
    writeFileSync(join(work, LONG), DOCUMENT)
    const dispatch = w.deps.dispatch
    w.deps.dispatch = async (...args) => {
      const handle = await dispatch(...args)
      w.plan.draft = { ...(w.plan.draft as PlanDraft), tranche: NAME }
      return handle
    }
    const result = await build(w)
    expect(result.kind, result.message).toBe('stopped')
    expect(printed.join('\n')).toContain(`The plan is named \`${NAME}\``)
  })

  it('refuses, naming the label limit and starting no Planner, when another document holds the shortened name', async () => {
    const w = world()
    writeFileSync(join(work, LONG), DOCUMENT)
    mkdirSync(join(root, 'runtime', 'build'), { recursive: true })
    writeFileSync(
      join(root, 'runtime', 'build', `${NAME}.json`),
      JSON.stringify({ document: 'docs/other.md', sha256: 'x', tranche: NAME, agent: 'codex', planning: null })
    )
    const result = await build(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain('50 characters')
    expect(planners(w)).toBe(0)
  })
})

describe('a plan published while the batch over every plan runs', () => {
  async function approved(w: World) {
    const fingerprint = fingerprintOf((await first(w)).message)
    const after = await runBuild({ approve: fingerprint }, w.deps)
    const later = await first(w)
    return { after: after.message, later: later.message, kind: after.kind }
  }

  it('names, for every plan, the batch that answered, its agent and a status command that answers', async () => {
    const w: World = world({
      startBatch: async () => {
        recordProcess(w.processes, EVERY_PLAN_BATCH, 777)
        return { pid: 777, logFile: '/logs/all.log', started: false, everyPlan: { agent: 'claude' } }
      }
    })
    const { after, later, kind } = await approved(w)
    expect(kind).toBe('started')
    expect(after).toContain(
      'The batch over every plan was already running and takes its tasks, on claude: process 777.'
    )
    expect(later).toContain('The batch over every plan takes its tasks, on claude, as process 777.')
    for (const message of [after, later]) {
      expect(message).toContain('vinaya batch status --all')
      expect(message).not.toContain(`vinaya batch status ${TRANCHE}`)
    }
  })

  it('keeps, for every plan with a batch of its own, both messages as before', async () => {
    const { after, later } = await approved(world())
    expect(after).toContain('Its batch is running in the background on codex: process 4242.')
    expect(later).toContain('Its batch was started on codex as process 4242.')
    for (const message of [after, later]) {
      expect(message).toContain(`vinaya batch status ${TRANCHE}`)
      expect(message).not.toContain('every plan')
    }
  })
})

describe('a second build says whether the plan’s batch runs', () => {
  const tasks = [{ id: '1', issue: 101, dependsOn: [], conflictsWith: [] }]
  const record = (batch: string) =>
    recordBatch(runtimeOf(), REPO, { tranche: batch, agent: 'codex', capacity: 1 }, tasks)
  const complete = (batch: string) => recordBatchCompletion(runtimeOf(), REPO, record(batch), [])

  /** The batches a plan can be taken by: its own, and the one over every plan. `own` is the name of that batch. */
  const takers = [
    { kind: 'the plan’s own batch', own: TRANCHE, status: `vinaya batch status ${TRANCHE}` },
    { kind: 'the batch over every plan', own: EVERY_PLAN_BATCH, status: 'vinaya batch status --all' }
  ]

  /** A published plan whose build kept process 4242 of the batch `own`, which recorded itself. */
  async function published(own: string): Promise<World> {
    const w: World = world(
      own === EVERY_PLAN_BATCH
        ? {
            startBatch: async () => {
              w.calls.push('batch every plan')
              recordProcess(w.processes, own, 4242)
              return { pid: 4242, logFile: null, started: true, everyPlan: { agent: 'claude' } }
            }
          }
        : {}
    )
    await runBuild({ approve: fingerprintOf((await first(w)).message) }, w.deps)
    return w
  }

  /** The content of the files the answer reads: the build record and the batch's own, `null` for one not there. */
  const files = (own: string) =>
    [
      join(runtimeOf(), 'build', `${TRANCHE}.json`),
      batchProcessRecordPath(runtimeOf(), batchScope(own)),
      batchRecordPath(runtimeOf(), batchScope(own)),
      batchCompletionPath(runtimeOf(), batchScope(own))
    ].map((path) => (existsSync(path) ? readFileSync(path, 'utf8') : null))

  const ended = (own: string) => releaseBatchProcess(runtimeOf(), batchScope(own), { pid: 4242 })

  for (const { kind, own, status } of takers) {
    it(`says ${kind} was cut off, names the command that starts it, and starts nothing`, async () => {
      const w = await published(own)
      record(own)
      w.processes.delete(4242)
      const before = files(own)
      const calls = [...w.calls]
      const result = await first(w)
      expect(result.kind).toBe('stopped')
      expect(result.message).toContain('no longer runs')
      expect(result.message).toContain('vinaya task continue')
      expect(result.message).not.toContain('4242')
      expect(w.calls).toEqual(calls)
      expect(files(own)).toEqual(before)
    })

    it(`names the process that runs ${kind} now, after it moved to newer source`, async () => {
      const w = await published(own)
      recordProcess(w.processes, own, 5000, 4242)
      const { message } = await first(w)
      expect(message).toContain('as process 5000.')
      expect(message).not.toContain('4242')
      expect(message).toContain(status)
    })

    it(`says no batch process runs when ${kind} ended and was neither completed nor cut off`, async () => {
      const w = await published(own)
      record(own)
      ended(own)
      const { message } = await first(w)
      expect(message).toContain('No batch process runs now.')
      expect(message).toContain(status)
      expect(message).not.toContain('4242')
      expect(message).not.toContain('task continue')
    })

    it(`does not tell to continue ${kind} when it was cut off and has no readable record`, async () => {
      const w = await published(own)
      w.processes.delete(4242)
      const { message } = await first(w)
      expect(message).toContain(status)
      expect(message).not.toContain('task continue')
      expect(message).not.toContain('No batch process runs')
      expect(message).not.toContain('4242')
    })

    it(`answers without a process number when the files of ${kind} cannot be read`, async () => {
      const w = await published(own)
      writeFileSync(batchProcessRecordPath(runtimeOf(), batchScope(own)), 'not a record')
      const result = await first(w)
      expect(result.kind).toBe('stopped')
      expect(result.message).toContain(status)
      expect(result.message).not.toContain('4242')
      expect(result.message).not.toContain('No batch process runs')
    })
  }

  it('says the plan’s own batch has completed when it left no process record', async () => {
    const w = await published(TRANCHE)
    complete(TRANCHE)
    ended(TRANCHE)
    const { message } = await first(w)
    expect(message).toContain('Its batch has completed.')
    expect(message).not.toContain('4242')
  })

  it('never calls the plan completed because the batch over every plan did', async () => {
    const w = await published(EVERY_PLAN_BATCH)
    complete(EVERY_PLAN_BATCH)
    ended(EVERY_PLAN_BATCH)
    const { message } = await first(w)
    expect(message).not.toContain('has completed')
    expect(message).toContain('No batch process runs now.')
  })

  it('answers without a process number when the repository cannot be told', async () => {
    const w = await published(TRANCHE)
    const result = await runBuild(
      { document: FILE, agent: 'codex' },
      {
        ...w.deps,
        batchReaders: async () => {
          throw new Error('no repository')
        }
      }
    )
    expect(result.message).toContain('Its batch was started on codex. To see where it stands, run:')
  })
})

describe('a build and an agent\u2019s usage limit', () => {
  const on = () => ({ planning: { autoApprove: true } }) as never
  const HOUR = 3_600_000
  const START = Date.parse('2026-05-04T10:00:00Z')

  /** A world on an injected clock: a pause moves the clock, and `during` runs inside each one. */
  function clocked(over: Partial<BuildDeps> = {}) {
    const clock = { now: START, pauses: [] as number[], during: () => {} }
    const printed: string[] = []
    const w = world({
      now: () => clock.now,
      sleep: async (ms) => {
        clock.pauses.push(ms)
        clock.during()
        clock.now += ms
      },
      out: (line) => printed.push(line),
      ...over
    })
    return { w, clock, printed, waits: () => printed.filter((line) => line.startsWith('The build waits')) }
  }

  /** The Planner dispatches named by `limits` end at a usage limit, after `stored` had its effect. */
  function limited(w: World, limits: (number | null | undefined)[], stored: () => void = () => {}) {
    const dispatch = w.deps.dispatch
    const seats: (readonly string[])[] = []
    let n = 0
    w.deps.dispatch = async (...args) => {
      seats.push(args[3].plannerSeat?.args ?? [])
      const resetAtMs = limits[n++]
      if (resetAtMs === undefined) return dispatch(...args)
      w.calls.push('dispatch limited')
      stored()
      return { failureReason: 'usage-limit', usageLimit: { agent: 'codex', message: 'limit', resetAtMs } } as never
    }
    return seats
  }

  const stopRecord = () => JSON.parse(readFileSync(join(root, 'runtime', 'build', `${TRANCHE}.json`), 'utf8'))

  it('waits for the usage limit of the first Planner, names the agent and the time, and goes on', async () => {
    const { w, clock, waits } = clocked()
    limited(w, [START + HOUR])
    let held: unknown = null
    clock.during = () => {
      held = stopRecord().planning
    }
    const result = await first(w)
    expect(result.kind, result.message).toBe('stopped')
    expect(result.message).toContain('Fingerprint:')
    expect(planners(w)).toBe(2)
    expect(clock.now).toBeGreaterThanOrEqual(START + HOUR)
    expect(Math.max(...clock.pauses)).toBeLessThanOrEqual(60_000)
    expect(held).toEqual({ pid: 1, startTime: 'now' })
    expect(waits()).toHaveLength(1)
    expect(waits()[0]).toContain('usage limit (codex), resets 2026-05-')
    expect(w.records).toEqual([])
  })

  it('waits for the usage limit of a correction and corrects the plan stored by then', async () => {
    const { w, waits } = clocked({ loadTrustAnchor: on })
    w.answers.reviewFindings = [{ task: 1, question: 2, resolution: 'name a check' }]
    const change = (note: string) => {
      const { scopeDocument: _dropped, ...draft } = w.plan.draft as PlanDraft
      w.plan.draft = { ...draft, tasks: draft.tasks.map((t) => ({ ...t, body: `${t.body}\n${note}` })) }
    }
    const planner = w.deps.dispatch
    let n = 0
    w.deps.dispatch = async (...args) => {
      if (n++ === 0) return planner(...args)
      w.prompts.push(args[2])
      const expected = args[3].plannerSeat?.args.at(-1)
      // The correction's own guard: the fingerprint it is started with is the stored one.
      expect(expected).toBe(`--plan-correction=${TRANCHE}:${draftFingerprint(w.plan.draft as PlanDraft)}`)
      if (n === 2) {
        change('half of the correction')
        return {
          failureReason: 'usage-limit',
          usageLimit: { agent: 'codex', message: 'limit', resetAtMs: START + HOUR }
        } as never
      }
      change('the rest of it')
      w.answers.reviewFindings = []
      return { failureReason: undefined } as never
    }
    const result = await first(w)
    expect(result.kind, result.message).toBe('started')
    expect(n).toBe(3)
    expect(w.prompts.at(-1)).toContain('half of the correction')
    expect(waits()).toHaveLength(1)
    expect(w.calls.filter((call) => call === 'plan_review_start')).toHaveLength(2)
  })

  it('waits for the usage limit of the reviewer and has the plan reviewed, counting no lost round', async () => {
    const printed: string[] = []
    const { w, clock } = clocked({ out: (line) => printed.push(line) })
    w.answers.reviewLimits = [{ agent: 'claude', resetAtMs: START + HOUR }]
    const result = await first(w)
    expect(result.kind, result.message).toBe('stopped')
    expect(clock.now).toBeGreaterThanOrEqual(START + HOUR)
    expect(printed.filter((line) => line.includes('usage limit (claude), resets'))).toHaveLength(1)
    expect(printed).toContain(`Plan review round 1 of \`${TRANCHE}\`: 0 findings, approved.`)
    expect(planners(w)).toBe(1)
    expect(w.records).toEqual([])
  })

  it('waits for the usage limit again after each new one', async () => {
    const { w, clock, waits } = clocked()
    limited(w, [START + HOUR, START + 3 * HOUR])
    w.answers.reviewLimits = [
      { agent: 'claude', resetAtMs: START + 4 * HOUR },
      { agent: 'claude', resetAtMs: START + 5 * HOUR }
    ]
    const result = await first(w)
    expect(result.kind, result.message).toBe('stopped')
    expect(result.message).toContain('Fingerprint:')
    expect(waits()).toHaveLength(4)
    expect(clock.now).toBeGreaterThanOrEqual(START + 5 * HOUR)
  })

  it('waits for the usage limit however far away the reset is', async () => {
    const { w, clock } = clocked()
    limited(w, [START + 30 * HOUR])
    const result = await first(w)
    expect(result.kind, result.message).toBe('stopped')
    expect(result.message).toContain('Fingerprint:')
    expect(clock.now).toBeGreaterThanOrEqual(START + 30 * HOUR)
  })

  it('stops at a usage limit with no reset while planning, names the command and records it', async () => {
    const { w, clock } = clocked()
    limited(w, [null])
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain("codex's usage limit")
    expect(result.message).toContain(`vinaya build ${FILE} --agent codex`)
    expect(clock.pauses).toEqual([])
    expect(w.records).toEqual([[TRANCHE, 'usage_limit']])
    expect(stopRecord().planning).toBeNull()
  })

  it('stops at a usage limit with no reset while reviewing, names the command and records it', async () => {
    const { w, clock } = clocked()
    w.answers.reviewLimits = [{ agent: 'claude', resetAtMs: null }]
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain("claude's usage limit")
    expect(result.message).toContain(`vinaya build ${FILE} --agent codex`)
    expect(clock.pauses).toEqual([])
    expect(w.records).toEqual([[TRANCHE, 'usage_limit']])
    expect((await first(w)).message).toContain('Fingerprint:')
    expect(planners(w)).toBe(1)
  })

  it('starts no Planner from a checkout that moved during the wait, and says why', async () => {
    const { w, clock } = clocked()
    limited(w, [START + HOUR])
    const before = git(work, 'rev-parse', 'HEAD')
    clock.during = () => {
      clock.during = () => {}
      writeFileSync(join(work, 'code.ts'), 'export const one = 2\n')
      git(work, 'commit', '-am', 'moved')
    }
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(`This checkout moved from ${before}`)
    expect(planners(w)).toBe(1)
    expect(w.records).toEqual([[TRANCHE, 'checkout_not_current']])
  })

  it('asks for no round from a checkout changed during the wait', async () => {
    const { w, clock } = clocked()
    w.answers.reviewLimits = [{ agent: 'claude', resetAtMs: START + HOUR }]
    clock.during = () => writeFileSync(join(work, 'code.ts'), 'export const one = 2\n')
    const result = await first(w)
    expect(result.message).toContain('uncommitted changes to tracked files differ')
    expect(w.calls.filter((call) => call === 'plan_review_start')).toHaveLength(1)
    expect(w.records).toEqual([[TRANCHE, 'checkout_not_current']])
  })
})

describe('a lost plan review', () => {
  const starts = (w: World) => w.calls.filter((call) => call === 'plan_review_start').length
  const printing = () => {
    const printed: string[] = []
    return { w: world({ out: (line) => printed.push(line) }), printed }
  }

  it('is read as lost from the refusal written as text the way the tool server writes it', () => {
    const { detail } = findingsRefusal([
      { check: 'plan-review', message: lostWords('malformed'), recovery: 'Again.', lostReview: 'malformed' }
    ])
    expect(refusalFindings(detail)).toEqual({ findings: [lostWords('malformed')], lostReview: 'malformed' })
  })

  for (const reason of ['malformed', 'incomplete', 'unverified', 'stale', 'rejected', 'wrong_role']) {
    it(`starts one more review after an answer lost as ${reason}, and ends as an approval does`, async () => {
      const { w, printed } = printing()
      w.answers.reviewLosses = [reason]
      const result = await first(w)
      expect(result.kind, result.message).toBe('stopped')
      expect(result.message).toContain('Fingerprint:')
      expect(starts(w)).toBe(2)
      expect(planners(w)).toBe(1)
      expect(printed.join('\n')).toContain(`was lost: ${lostWords(reason)}`)
      expect(printed).toContain(`Plan review round 1 of \`${TRANCHE}\`: 0 findings, approved.`)
      expect(w.records).toEqual([])
    })
  }

  const stopsAsLost = async (losses: string[], reviews: number) => {
    const { w } = printing()
    w.answers.reviewLosses = [...losses]
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(starts(w)).toBe(reviews)
    expect(result.message).toContain(`was lost: ${lostWords(losses.at(-1) as string)}`)
    expect(result.message).toContain('The plan itself was not judged')
    expect(result.message).toContain(`vinaya build ${FILE} --agent codex`)
    expect(result.message).not.toContain('When it is fixed')
    expect(w.records).toEqual([[TRANCHE, 'review_failed']])
  }

  it('stops as lost after a second unusable answer', () => stopsAsLost(['malformed', 'unverified'], 2))

  it('stops as lost when the second review is lost for another reason', () =>
    stopsAsLost(['incomplete', 'timed_out'], 2))

  for (const reason of ['missing', 'timed_out', 'context_exhausted', 'provider_error', 'cancelled', 'unstaged']) {
    it(`repeats no review lost as ${reason}`, () => stopsAsLost([reason], 1))
  }

  it('waits out a usage limit the repeated review meets', async () => {
    let now = 0
    const w = world({
      now: () => now,
      sleep: async (ms) => {
        now += ms
      }
    })
    w.answers.reviewLosses = ['malformed']
    const seat = w.deps.planner
    w.deps.planner = (...args) => {
      const inner = seat(...args)
      return {
        ...inner,
        call: async (tool, input) => {
          const answer = await inner.call(tool, input)
          // The limit is met by the review after the lost one.
          if (tool === 'plan_review_start' && !answer.ok && 'lostReview' in answer) {
            w.answers.reviewLimits = [{ agent: 'claude', resetAtMs: 1000 }]
          }
          return answer
        }
      }
    }
    const result = await first(w)
    expect(result.message).toContain('Fingerprint:')
    expect(starts(w)).toBe(3)
    expect(now).toBeGreaterThan(0)
  })

  it('does not repeat a refused start', async () => {
    const w = world()
    w.answers.reviewError = 'review has stopped for lack of progress'
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(starts(w)).toBe(1)
    expect(result.message).toContain('When it is fixed')
  })
})

describe('a stop on findings names the next step', () => {
  for (const [agent, how] of [
    ['claude', 'open the Planner in Claude Code with `/vinaya planner`'],
    ['codex', 'open the Planner in Codex with the installed skill `vinaya-planner`']
  ] as const) {
    it(`for a build on ${agent}`, async () => {
      const w = world()
      w.answers.reviewFindings = [{ task: 1, question: 2, resolution: 'name a check' }]
      const result = await first(w, agent)
      expect(result.message).toContain(how)
      expect(result.message).toContain(`then, as your next message, ask it to correct the stored plan \`${TRANCHE}\``)
      expect(result.message).toContain(`\`vinaya build ${FILE} --agent ${agent}\``)
    })
  }
})

describe('a document that is not committed', () => {
  const NOTE = 'no task can read, create or change it'
  const PINNED = `task 1: it pins the document \`${FILE}\``
  const PINS = `**Boundary** — Pinned files: \`${FILE}\`.\n\n## Surface\n\nin: docs\nout: apps\n`

  const untracked = (): void => {
    git(work, 'rm', '--cached', '--quiet', FILE)
    git(work, 'commit', '-m', 'drop the document')
    git(work, 'push', 'origin', 'main')
  }
  const changed = (): void => writeFileSync(join(work, FILE), `${DOCUMENT}- A reader picks the format.\n`)
  const states = [
    ['an untracked document', untracked],
    ['a committed document with other text', changed]
  ] as const

  /** A world whose Planner gives task 1 a pin of the document on each of its first `times` runs. */
  function pinningWorld(times: number, over: Partial<BuildDeps> = {}): World {
    const w = world(over)
    const plain = w.deps.dispatch
    let runs = 0
    w.deps.dispatch = async (role, agent, prompt, opts) => {
      const answer = await plain(role, agent, prompt, opts)
      runs += 1
      const body = runs <= times ? `${PINS}\nDraft ${runs}.` : `Draft ${runs}.`
      const draft = w.plan.draft as PlanDraft
      w.plan.draft = { ...draft, tasks: draft.tasks.map((t) => (t.number === 1 ? { ...t, body } : t)) }
      return answer
    }
    return w
  }
  const reviews = (w: World) => w.calls.filter((call) => call === 'plan_review_start').length

  /** The prompts of a first plan and of its correction, the check refusing only the first plan. */
  async function bothPrompts(path: string): Promise<string[]> {
    const w = world({ loadTrustAnchor: autoApproveOn })
    w.answers.checkFindings = ['task 1: no Surface']
    const plain = w.deps.dispatch
    let runs = 0
    w.deps.dispatch = async (role, agent, prompt, opts) => {
      runs += 1
      if (runs > 1) w.answers.checkFindings = []
      return plain(role, agent, prompt, opts)
    }
    await runBuild({ document: path, agent: 'codex' }, w.deps)
    expect(w.prompts).toHaveLength(2)
    return w.prompts
  }

  for (const [state, arrange] of states) {
    it(`tells the Planner of ${state} on a first plan and on a correction`, async () => {
      arrange()
      for (const prompt of await bothPrompts(FILE)) {
        expect(prompt).toContain(`The document \`${FILE}\` is not committed`)
        expect(prompt).toContain(NOTE)
      }
    })

    it(`starts no review round for a stored plan that pins ${state}`, async () => {
      arrange()
      const w = pinningWorld(1)
      const result = await first(w)
      expect(result.kind).toBe('refused')
      expect(result.message).toContain(PINNED)
      expect(reviews(w)).toBe(0)
      expect(w.records).toEqual([[TRANCHE, 'check_findings']])
    })

    it(`corrects a plan that pins ${state} and reviews the corrected one`, async () => {
      arrange()
      const w = pinningWorld(1, { loadTrustAnchor: autoApproveOn })
      expect((await first(w)).kind).toBe('started')
      expect(planners(w)).toBe(2)
      expect(w.prompts[1]).toContain(PINNED)
      expect(reviews(w)).toBe(1)
    })
  }

  it('says nothing of a document committed with the same text', async () => {
    for (const prompt of await bothPrompts(FILE)) expect(prompt).not.toContain(NOTE)
  })

  it('says nothing of a document outside the repository', async () => {
    const outside = join(root, 'export-lists.md')
    writeFileSync(outside, DOCUMENT)
    for (const prompt of await bothPrompts(outside)) expect(prompt).not.toContain(NOTE)
  })

  it('stops at the correction limit with no review round spent', async () => {
    untracked()
    const w = pinningWorld(Number.POSITIVE_INFINITY, { loadTrustAnchor: autoApproveOn })
    const result = await first(w)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(PINNED)
    expect(planners(w)).toBe(1 + w.answers.roundsAllowed)
    expect(reviews(w)).toBe(0)
  })

  it('names the branch to commit it to, and goes on to the review after that commit', async () => {
    untracked()
    const w = pinningWorld(1)
    const stopped = await first(w)
    expect(stopped.message).toContain(`committing \`${FILE}\` to the default branch \`main\` and pushing it`)
    git(work, 'add', FILE)
    git(work, 'commit', '-m', 'the document')
    git(work, 'push', 'origin', 'main')
    const again = await first(w)
    expect(again.message).toContain('Fingerprint:')
    expect(again.message).not.toContain(PINNED)
    expect(planners(w)).toBe(1)
    expect(reviews(w)).toBe(1)
  })

  it('reviews a plan that pins the document when it is committed with the same text', async () => {
    const w = pinningWorld(1)
    expect((await first(w)).message).toContain('Fingerprint:')
    expect(reviews(w)).toBe(1)
  })

  it('publishes nothing when the pinned document changed after the review', async () => {
    const w = pinningWorld(1)
    const approve = fingerprintOf((await first(w)).message)
    changed()
    const result = await runBuild({ approve }, w.deps)
    expect(result.kind).toBe('refused')
    expect(result.message).toContain(PINNED)
    expect(w.calls).not.toContain('plan_publish')
    expect(w.writes).toEqual([])
  })

  it('reviews a plan that does not pin the uncommitted document', async () => {
    untracked()
    const w = world()
    expect((await first(w)).message).toContain('Fingerprint:')
    expect(reviews(w)).toBe(1)
  })
})
