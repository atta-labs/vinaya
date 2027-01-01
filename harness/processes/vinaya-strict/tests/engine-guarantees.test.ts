import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse } from 'yaml'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import { changedReviewInputs, handedFindings } from '../executing/actions'
import { type CompletedReview, reviewResultJsonSchema } from '../executing/code-reviewer/review-result'
import { liveHandoffDeps } from '../executing/handoff'
import type { DispatchHandle } from '../loops/dev-review/dispatch/dispatch'
import { pauseMarker, postPauseComment, renderPauseComment } from '../loops/dev-review/driver/pause-resume'
import { buildVerdictFromReview, heldVerdictPath } from '../loops/dev-review/driver/reviewer-dispatch'
import {
  type Observed,
  review,
  runV2,
  type Scenario,
  setUpWorld,
  TASK as V2_TASK,
  tearDownWorld,
  type World
} from '../loops/dev-review/v2/v2-world'
import { type DriverLogLine, newestStage, PAUSED_STAGE_ACTOR, parseDriverLogLine } from '../tools/follow-view'
import { postPullRequestComment } from '@harness/kernel/adapters/code-host/github/pull-request-comments'
import type { ReviewInputManifest } from '../tools/task-contract/review-input-manifest'
import { DEFAULT_REVIEW_POLICY } from '../tools/task-contract/review-policy'
import type { EngineScenarioRun } from './dev-review-engine-loop-adapter'
import { storedEngineScenario } from './engine-corpus-store'
import { useRuntimeDir } from './round-fakes'

/**
 * The register's product guarantees that no other Engine test proved, each proved here on the Engine's own Flow,
 * actions, stored corpus runs and version-2 runs. Every check is a pure function of what the Engine produced, so each
 * case runs it twice: on the real output, where it reports nothing, and on output with the guarantee's behaviour
 * switched off, where it names the guarantee. None of these cases runs the original loop.
 */

const PROCESS_FOLDER = resolve(import.meta.dir, '..')
const AGENTS = ['claude', 'codex'] as const

// --- INV-054: both reviewers run side by side on one candidate, and the verdicts are held after both -------------

interface FlowStep {
  id: string
  type: string
  action?: string
  role?: string
  depends_on?: string[]
}

/** Every way a Flow's steps fail to fan the two reviewers out from one dispatch and join them before holding. */
function reviewerFanOutViolations(steps: readonly FlowStep[]): string[] {
  const byId = new Map(steps.map((step) => [step.id, step]))
  const out: string[] = []
  const reviewers = steps.filter((step) => step.type === 'agent' && /^(code|security)-reviewer$/.test(step.role ?? ''))
  if (reviewers.length !== 2) out.push(`INV-054: ${reviewers.length} reviewer steps, not 2`)
  for (const reviewer of reviewers) {
    // Each reviewer waits on the one dispatch alone, never on its sibling: the Engine runs both at once.
    if (JSON.stringify(reviewer.depends_on ?? []) !== JSON.stringify(['dispatch-reviewers']))
      out.push(`INV-054: ${reviewer.id} depends on ${JSON.stringify(reviewer.depends_on ?? [])}`)
  }
  if (byId.get('dispatch-reviewers')?.action !== 'vinaya.dispatch-reviewers')
    out.push('INV-054: no dispatch-reviewers step')
  const holding = byId.get('validate-reviewer-outputs')
  const joined = [...(holding?.depends_on ?? [])].sort()
  // The holding step may also wait on other side-by-side work of the round; it must wait on both reviewers.
  const both = reviewers.every((reviewer) => joined.includes(reviewer.id))
  if (holding?.action !== 'vinaya.validate-reviewer-outputs' || !both)
    out.push(`INV-054: the step that holds the verdicts joins ${JSON.stringify(joined)}`)
  return out
}

const flowSteps = (flow: string): FlowStep[] =>
  (parse(readFileSync(loadProcess(PROCESS_FOLDER, { flow }).flowPath, 'utf8')) as { steps: FlowStep[] }).steps

describe('INV-054: the two reviewers fan out from one dispatch and join before any verdict is held', () => {
  for (const flow of ['v1', 'v2']) {
    test(`flow ${flow}: each reviewer waits on the dispatch alone, and the holding step waits on both`, () => {
      expect(reviewerFanOutViolations(flowSteps(flow))).toEqual([])
    })

    test(`flow ${flow}: a reviewer that waits on its sibling, or a holding step that waits on one, is reported`, () => {
      const serial = flowSteps(flow).map((step) =>
        step.id === 'security-review' ? { ...step, depends_on: ['dispatch-reviewers', 'code-review'] } : step
      )
      expect(reviewerFanOutViolations(serial)).toEqual([
        'INV-054: security-review depends on ["dispatch-reviewers","code-review"]'
      ])
      const early = flowSteps(flow).map((step) =>
        step.id === 'validate-reviewer-outputs' ? { ...step, depends_on: ['code-review'] } : step
      )
      expect(reviewerFanOutViolations(early)).toEqual([
        'INV-054: the step that holds the verdicts joins ["code-review"]'
      ])
    })
  }
})

// --- INV-059: a reviewer reports no finding ids; the controller assigns them ---------------------------------------

const HEAD = 'a'.repeat(40)
const MANIFEST: ReviewInputManifest = {
  headSha: HEAD,
  baseSha: 'e'.repeat(40),
  briefHash: 'b'.repeat(64),
  objectivesVersion: 'c'.repeat(64),
  rulingOrdinal: 0,
  policyDigest: 'd'.repeat(64)
}
const HANDLE: DispatchHandle = {
  exitCode: 0,
  durationMs: 100,
  usage: { input: 10, output: 5 },
  resumeId: 'session-1',
  timedOut: false
}

/** The property names a reviewer's finding may carry on the wire, read from the schema the vendor is handed. */
function wireFindingProperties(schema: Record<string, unknown>): string[] {
  const variants = ((schema.properties as Record<string, any>).reviewResult.anyOf ??
    (schema.properties as Record<string, any>).reviewResult.oneOf) as Array<Record<string, any>>
  const completed = variants.find((variant) => variant.properties?.status?.const === 'completed')
  return Object.keys(completed?.properties.findings.items.properties ?? {}).sort()
}

/** Every way a finding id is left to the reviewer, or assigned by anything but the controller's order. */
function findingIdViolations(wireProperties: readonly string[], handedIds: readonly string[], round: number): string[] {
  const out: string[] = []
  for (const name of wireProperties)
    if (/^(id|findingId|finding_id)$/i.test(name)) out.push(`INV-059: wire field ${name}`)
  const expected = handedIds.map((_, index) => `R${round}-CR-${index + 1}`)
  if (JSON.stringify(handedIds) !== JSON.stringify(expected)) out.push(`INV-059: handed ids ${handedIds.join(',')}`)
  return out
}

function handedIdsFor(round: number, review: CompletedReview): string[] {
  const { observation } = buildVerdictFromReview(
    'reviewer',
    review,
    'claude',
    59,
    HANDLE,
    MANIFEST,
    DEFAULT_REVIEW_POLICY,
    []
  )
  return Object.keys(handedFindings(round, [observation]))
}

describe('INV-059: a reviewer result carries no finding ids, and the controller numbers each accepted finding', () => {
  const review: CompletedReview = {
    schemaVersion: 1,
    status: 'completed',
    role: 'code-reviewer',
    headSha: HEAD,
    manifestDigest: 'f'.repeat(64),
    summary: 'Two findings.',
    findings: [
      { severity: 'BLOCKER', file: 'src/a.ts', line: 3, description: 'the first finding' },
      { severity: 'MAJOR', file: 'src/b.ts', line: null, description: 'the second finding' }
    ],
    objectiveResults: []
  }

  test('neither reviewer schema has a finding id, and the ids are the round and the order the controller read', () => {
    for (const role of ['code-reviewer', 'security-reviewer'] as const) {
      expect(wireFindingProperties(reviewResultJsonSchema(role))).not.toContain('id')
      expect(wireFindingProperties(reviewResultJsonSchema(role)).length).toBeGreaterThan(0)
    }
    const handed = handedIdsFor(2, review)
    expect(handed).toEqual(['R2-CR-1', 'R2-CR-2'])
    expect(findingIdViolations(wireFindingProperties(reviewResultJsonSchema('code-reviewer')), handed, 2)).toEqual([])
  })

  test('a schema that asks the reviewer for an id, or ids out of the controller order, is reported', () => {
    const properties = [...wireFindingProperties(reviewResultJsonSchema('code-reviewer')), 'id']
    expect(findingIdViolations(properties, ['R2-CR-2', 'R2-CR-1'], 2)).toEqual([
      'INV-059: wire field id',
      'INV-059: handed ids R2-CR-2,R2-CR-1'
    ])
  })
})

// --- INV-063: a brief or a policy that moved while the reviewers ran is a change of review inputs -----------------

describe('INV-063: the brief and the policy are re-read against the dispatched snapshot', () => {
  test('a moved brief and a moved policy are each named, and unchanged inputs name nothing', () => {
    expect(changedReviewInputs(MANIFEST, { ...MANIFEST })).toEqual([])
    expect(changedReviewInputs(MANIFEST, { ...MANIFEST, briefHash: '1'.repeat(64) })).toEqual(['briefHash'])
    expect(changedReviewInputs(MANIFEST, { ...MANIFEST, policyDigest: '2'.repeat(64) })).toEqual(['policyDigest'])
    expect(
      changedReviewInputs(MANIFEST, { ...MANIFEST, briefHash: '1'.repeat(64), policyDigest: '2'.repeat(64) })
    ).toEqual(['briefHash', 'policyDigest'])
  })

  describe('on a version-2 Engine run', () => {
    beforeAll(setUpWorld)
    afterAll(tearDownWorld)

    /** Every way a run whose review inputs moved while the reviewers ran breaks the guarantee. */
    const movedInputViolations = (observed: Observed, pause: string): string[] => {
      const out: string[] = []
      if (observed.outcome !== `pause:${pause}`) out.push(`INV-063: ended ${observed.outcome}, not pause:${pause}`)
      for (const role of ['reviewer', 'security'] as const)
        if (existsSync(heldVerdictPath(observed.world.runtimeDir, V2_TASK, 1, role)))
          out.push(`INV-063: the ${role} verdict was held`)
      if (observed.published.length > 0) out.push('INV-063: the round was published')
      return out
    }
    const moving = (move: (world: World) => void): Scenario => ({
      reviewer: (role, attempt, world, prompt) =>
        role === 'security-reviewer' && attempt === 1
          ? { output: review(role, prompt, world, false), act: () => move(world) }
          : 'approve'
    })

    // A ruling posted mid-round is proved by round-decisions.test.ts; this world's rulings move only on the pull request,
    // which a version-2 round under review has not opened yet.
    test('a brief or an objective that moved while the reviewers ran discards both verdicts and pauses', async () => {
      const cases: Array<[string, (world: World) => void]> = [
        [
          'brief_superseded',
          (world) => {
            world.briefNote = '\nA superseding note.\n'
          }
        ],
        ['objectives_changed', (world) => void world.objectives.push({ id: 'O2', text: 'Also do this.' })]
      ]
      for (const [pause, move] of cases)
        expect({ pause, found: movedInputViolations(await runV2('claude', moving(move)), pause) }).toEqual({
          pause,
          found: []
        })
    })

    test('the same run with nothing moved holds both verdicts and publishes, which the check reports', async () => {
      const found = movedInputViolations(
        await runV2(
          'claude',
          moving(() => {})
        ),
        'brief_superseded'
      )
      expect(found).toEqual([
        'INV-063: ended completed, not pause:brief_superseded',
        'INV-063: the reviewer verdict was held',
        'INV-063: the security verdict was held',
        'INV-063: the round was published'
      ])
    })
  })
})

// --- INV-094: a run that takes a task over records its stage before it dispatches anything ----------------------

const isRunStartLine = (line: DriverLogLine): boolean =>
  line.kind === 'primary' && line.mark === 'round' && (line.words === 'run started' || line.words === 'Resumed')
const isDispatchLine = (line: DriverLogLine): boolean =>
  line.kind === 'primary' &&
  /^The (?:developer|code reviewer|security reviewer) is (?:working|reviewing)\b/.test(line.words)
/** The index of the newest driver's own start line in a driver log, or -1. */
const lastRunStart = (lines: readonly string[]): number => {
  const parsed = lines.map(parseDriverLogLine)
  for (let i = parsed.length - 1; i >= 0; i -= 1) if (isRunStartLine(parsed[i] as DriverLogLine)) return i
  return -1
}

/**
 * Every way the last driver of a driver log breaks the guarantee: the stage a reader sees at its first dispatch is
 * still the earlier run's, or is a pause, or names an earlier round than the one the earlier run reached.
 */
function takeoverStageViolations(lines: readonly string[]): string[] {
  const parsed = lines.map(parseDriverLogLine)
  const start = lastRunStart(lines)
  const before = newestStage(lines.slice(0, start))
  if (start <= 0 || before === null) return ['INV-094: the log holds no earlier run to take over']
  const firstDispatch = parsed.findIndex((line, i) => i > start && isDispatchLine(line))
  if (firstDispatch === -1) return ['INV-094: the taking-over driver dispatched nothing']
  const seen = newestStage(lines.slice(0, firstDispatch))
  const out: string[] = []
  if (seen === null || seen.ended) out.push('INV-094: no stage recorded before the first dispatch')
  else {
    if (PAUSED_STAGE_ACTOR[seen.stage] !== undefined) out.push(`INV-094: the stage at dispatch is ${seen.stage}`)
    if (seen.round < before.round) out.push(`INV-094: round ${seen.round} after round ${before.round}`)
  }
  return out
}

describe('INV-094: a version-2 run that takes a paused task over records its stage before any dispatch', () => {
  beforeAll(setUpWorld)
  afterAll(tearDownWorld)
  let log: string[] = []

  beforeAll(async () => {
    let developerOutputReads = 0
    const observed = await runV2('claude', {
      // Round 1's code reviewer asks for changes, so round 2 is reached; round 2 pauses, and a new driver takes over.
      reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve'),
      after: {
        'validate-developer-output': () => {
          developerOutputReads += 1
          if (developerOutputReads === 2) throw new Error('the forge connection dropped')
        }
      },
      continueAfterPause: { beforeResume: () => {} }
    })
    expect(observed.driverLegs).toBe(2)
    expect(observed.outcome).toBe('completed')
    log = readFileSync(
      join(observed.world.runtimeDir, 'tasks-execution', String(V2_TASK), 'output', 'driver.log'),
      'utf8'
    ).split('\n')
  }, 120_000)

  test('the stage a reader sees at the first dispatch is the new run round 2, not the earlier pause', () => {
    const start = lastRunStart(log)
    expect(newestStage(log.slice(0, start))).toMatchObject({ round: 2, stage: 'paused_operator' })
    expect(takeoverStageViolations(log)).toEqual([])
  })

  test('the same log with the new run stage lines removed, or its round lowered, is reported', () => {
    const start = lastRunStart(log)
    const isStage = (line: string) => / \[stage=/.test(line)
    const silent = log.filter((line, i) => i <= start || !isStage(line))
    expect(takeoverStageViolations(silent)).toEqual(['INV-094: no stage recorded before the first dispatch'])
    const regressed = log.map((line, i) => (i > start && isStage(line) ? line.replace('round=2', 'round=1') : line))
    expect(takeoverStageViolations(regressed)).toEqual(['INV-094: round 1 after round 2'])
  })
})

// --- INV-033 and INV-123: a refused publication is sent back at most twice, as a structured refusal ---------------

interface ForgeLine {
  kind: string
  role?: string
  marker?: string
  result?: { ok?: boolean; error?: { errorClass?: unknown; check?: unknown; output?: unknown } }
}

const readForge = (runtimeDir: string): ForgeLine[] =>
  readFileSync(join(runtimeDir, 'forge.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ForgeLine)

/**
 * Every way the refused-publication run breaks its guarantees: a refusal that is not a structured result handed back
 * in the call itself (INV-123), more than two Developer turns sent back after the first refusal (INV-033), or any
 * commit, push or pull request the refusal let through.
 */
function refusedPublicationViolations(lines: readonly ForgeLine[]): string[] {
  const out: string[] = []
  const firstRefusal = lines.findIndex((line) => line.kind === 'tool-result')
  if (firstRefusal === -1) return ['INV-123: no publication result reached the Developer']
  for (const line of lines.filter((entry) => entry.kind === 'tool-result')) {
    const error = line.result?.error
    if (
      line.result?.ok !== false ||
      typeof error?.errorClass !== 'string' ||
      error.check !== 'publication-preconditions' ||
      typeof error.output !== 'string'
    )
      out.push(`INV-123: an unstructured refusal ${JSON.stringify(line.result)}`)
  }
  const sentBack = lines
    .slice(firstRefusal + 1)
    .filter((line) => line.kind === 'spawn' && line.role === 'developer').length
  if (sentBack > 2) out.push(`INV-033: sent back ${sentBack} times`)
  for (const kind of ['commit', 'push', 'pr-open', 'published'])
    if (lines.some((line) => line.kind === kind)) out.push(`INV-033: a ${kind} after a refusal`)
  if (!lines.some((line) => line.marker === pauseMarker('infrastructure'))) out.push('INV-033: the run never paused')
  return out
}

describe('INV-033 and INV-123: a refused publication on the Engine', () => {
  for (const agent of AGENTS) {
    test(`${agent}: each refusal is a structured result in the call, sent back at most twice, then a pause`, async () => {
      const found: string[][] = []
      const tampered: string[][] = []
      await storedEngineScenario('isolation-refusal', agent, {
        inspect: (run: EngineScenarioRun) => {
          const lines = readForge(run.runtimeDir)
          found.push(refusedPublicationViolations(lines))
          // The same run with the guarantees switched off: a plain-text refusal and three more turns sent back.
          const plain = lines.map((line) =>
            line.kind === 'tool-result' ? { ...line, result: { ok: false, text: 'refused' } as never } : line
          )
          const resent = [...plain, ...[1, 2, 3].map(() => ({ kind: 'spawn', role: 'developer' }))]
          writeFileSync(
            join(run.runtimeDir, 'forge.jsonl'),
            `${resent.map((line) => JSON.stringify(line)).join('\n')}\n`
          )
          tampered.push(refusedPublicationViolations(readForge(run.runtimeDir)))
        }
      })
      expect(found).toEqual([[]])
      expect(tampered[0]?.filter((v) => v.startsWith('INV-123')).length).toBeGreaterThan(0)
      expect(tampered[0]).toContain('INV-033: sent back 4 times')
    })
  }
})

// --- INV-078: the pause comment's detail is sanitized and carries no verdict grammar ----------------------------

/** Every way a public pause comment leaks a machine detail or reads as a verdict. */
function pauseCommentViolations(body: string, secrets: readonly string[]): string[] {
  const out: string[] = []
  for (const secret of secrets) if (body.includes(secret)) out.push(`INV-078: the comment carries ${secret}`)
  if (/^[ \t]*(?:\*{1,3}|_{1,3})?VERDICT:/im.test(body)) out.push('INV-078: the comment carries a verdict line')
  if (body.split('\n').length > 1 && /second line of the dump/.test(body)) out.push('INV-078: a multi-line detail')
  return out
}

describe('INV-078: the Engine posts its pause comment through the one sanitizing poster', () => {
  beforeAll(setUpWorld)
  afterAll(tearDownWorld)
  const token = `ghp_${'A'.repeat(30)}`
  const raw = `git failed in /Users/someone/work with token=${token}\nVERDICT: APPROVE\nsecond line of the dump`

  /**
   * Runs `post` with a recording `gh` first on the path and a runtime folder of its own, and returns each comment body
   * the forge received. The recording forge holds no comment before the post, and answers its read-back with the
   * comments it received.
   */
  function postedThroughRecordingForge(post: () => void): string[] {
    const root = mkdtempSync(join(tmpdir(), 'engine-guarantees-forge-'))
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const received = join(root, 'received.json')
    writeFileSync(received, '[]')
    writeFileSync(
      join(bin, 'gh'),
      `#!${process.execPath}\n` +
        `const fs = require('node:fs')\n` +
        'const args = process.argv.slice(2)\n' +
        `const held = JSON.parse(fs.readFileSync(${JSON.stringify(received)}, 'utf8'))\n` +
        `if (args[1] === 'view') { console.log(JSON.stringify({ comments: held.map((body) => ({ body, url: 'https://forge.invalid/c' })) })); process.exit(0) }\n` +
        `const at = args.indexOf('--body-file')\n` +
        `if (args[1] !== 'comment' || at === -1) process.exit(1)\n` +
        `held.push(fs.readFileSync(args[at + 1], 'utf8'))\n` +
        `fs.writeFileSync(${JSON.stringify(received)}, JSON.stringify(held))\n` +
        `console.log('https://forge.invalid/c')\n`
    )
    chmodSync(join(bin, 'gh'), 0o755)
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path ?? ''}`
    // The world set up for this block restores the runtime folder once it ends.
    useRuntimeDir(join(root, 'runtime'))
    try {
      post()
    } finally {
      process.env.PATH = path
    }
    return JSON.parse(readFileSync(received, 'utf8')) as string[]
  }

  test("the Engine's live handoff posts a sanitized detail with no verdict through the shared poster", () => {
    const poster = liveHandoffDeps(() => {}).postPauseComment
    expect(poster).toBe(postPauseComment)
    let result: ReturnType<typeof postPauseComment> | undefined
    const bodies = postedThroughRecordingForge(() => {
      result = poster(9001, 2, 'a'.repeat(40), 70, 'infrastructure', raw)
    })
    expect(result?.posted).toBe(true)
    expect(bodies).toHaveLength(1)
    expect(pauseCommentViolations(bodies[0] as string, ['/Users/someone', token])).toEqual([])
    expect(bodies[0]).toContain('git failed in ~/work')
  })

  test('the same comment posted with the sanitizer switched off is reported', () => {
    const bodies = postedThroughRecordingForge(() => {
      postPullRequestComment(
        '70',
        pauseMarker('infrastructure'),
        renderPauseComment(70, 'infrastructure', raw, undefined, 9001)
      )
    })
    expect(bodies).toHaveLength(1)
    expect(pauseCommentViolations(bodies[0] as string, ['/Users/someone', token])).toEqual([
      'INV-078: the comment carries /Users/someone',
      `INV-078: the comment carries ${token}`,
      'INV-078: the comment carries a verdict line',
      'INV-078: a multi-line detail'
    ])
  })
})

// --- a held pair counts only when its round was judged approved -------------------------------------------------

describe('a run that lost its checkpoint after the round was judged', () => {
  beforeAll(setUpWorld)
  afterAll(tearDownWorld)

  /**
   * One driver stops once round 1 is judged, on a pull request already open; its checkpoint is removed and a second
   * driver starts on the same head. `published` holds, per reviewer launch, how much had been published by then.
   */
  async function restartedAfterJudging(agent: (typeof AGENTS)[number], rejected: boolean) {
    const published: number[] = []
    const publications = (world: World) =>
      world.verdictHeads.length + world.readyRuns.length + world.carriedPosts.length
    const observed = await runV2(agent, {
      recoverHeld: true,
      attachAtRound: 1,
      setUp: (world) => void world.commit(true),
      reviewer: (role, attempt, world, prompt) => {
        published.push(publications(world))
        if (!rejected || role !== 'code-reviewer' || attempt !== 1) return 'approve'
        // The reviewer approves the code, and reports the objective as not met.
        const output = review(role, prompt, world, false)
        for (const result of output.reviewResult.objectiveResults) result.status = 'NOT MET'
        return { output }
      },
      restartAfter: {
        step: 'assess-round',
        beforeResume: ({ checkpointFile }) => {
          for (const suffix of ['', '-wal', '-shm']) rmSync(`${checkpointFile}${suffix}`, { force: true })
        }
      }
    })
    return { observed, published }
  }

  for (const agent of AGENTS) {
    test(`${agent}: a rejected round is judged again by both reviewers, and nothing is published before they approve`, async () => {
      const { observed, published } = await restartedAfterJudging(agent, true)
      expect(observed.driverLegs).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(2)
      expect(observed.spawns['security-reviewer']).toBe(2)
      expect(published).toEqual([0, 0, 0, 0])
      expect(observed.outcome).toBe('completed')
    }, 120_000)

    test(`${agent}: the same restart as after a rejected round, with the round approved, publishes with no second review`, async () => {
      const { observed } = await restartedAfterJudging(agent, false)
      expect(observed.driverLegs).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      // A recovered pair is posted as carried verdicts, a freshly judged one as the round's own: either publishes.
      expect(observed.published.length + observed.world.carriedPosts.length).toBeGreaterThan(0)
      expect(observed.world.readyRuns).toHaveLength(1)
      expect(observed.outcome).toBe('completed')
    }, 120_000)
  }
})
