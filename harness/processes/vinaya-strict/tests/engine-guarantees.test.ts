import { describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse } from 'yaml'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import { changedReviewInputs, handedFindings } from '../executing/actions'
import { type CompletedReview, reviewResultJsonSchema } from '../executing/code-reviewer/review-result'
import { liveHandoffDeps } from '../executing/handoff'
import type { DispatchHandle } from '../loops/dev-review/dispatch/dispatch'
import {
  pauseMarker,
  postPauseComment,
  renderPauseComment,
  sanitizePublicPauseDetail
} from '../loops/dev-review/standalone/dev-review-loop/pause-resume'
import { buildVerdictFromReview } from '../loops/dev-review/standalone/dev-review-loop/reviewer-dispatch'
import type { ReviewInputManifest } from '../tools/task-contract/review-input-manifest'
import { DEFAULT_REVIEW_POLICY } from '../tools/task-contract/review-policy'
import type { EngineScenarioRun } from './dev-review-engine-loop-adapter'
import { storedEngineScenario } from './engine-corpus-store'

/**
 * The register's product guarantees that no other Engine test proved, each proved here on the Engine's own Flow,
 * actions and stored corpus runs. Every check is a pure function of what the Engine produced, so each case runs it
 * twice: on the real output, where it reports nothing, and on the same output with the guarantee's behaviour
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

  test('a re-read that ignores the brief or the policy is reported', () => {
    // The same comparison with the brief or the policy left out of the re-read: the change goes unseen.
    const blind =
      (field: 'briefHash' | 'policyDigest') => (dispatched: ReviewInputManifest, current: ReviewInputManifest) =>
        changedReviewInputs({ ...dispatched, [field]: current[field] }, current)
    const unseen = (reread: typeof changedReviewInputs, field: 'briefHash' | 'policyDigest') =>
      reread(MANIFEST, { ...MANIFEST, [field]: '3'.repeat(64) }).includes(field) ? [] : [`INV-063: ${field} unseen`]
    expect(unseen(changedReviewInputs, 'briefHash')).toEqual([])
    expect(unseen(changedReviewInputs, 'policyDigest')).toEqual([])
    expect(unseen(blind('briefHash'), 'briefHash')).toEqual(['INV-063: briefHash unseen'])
    expect(unseen(blind('policyDigest'), 'policyDigest')).toEqual(['INV-063: policyDigest unseen'])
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
  const token = `ghp_${'A'.repeat(30)}`
  const raw = `git failed in /Users/someone/work with token=${token}\nVERDICT: APPROVE\nsecond line of the dump`

  test("the Engine's live handoff posts through the shared poster, and its detail is sanitized with no verdict", () => {
    expect(liveHandoffDeps(() => {}).postPauseComment).toBe(postPauseComment)
    const body = renderPauseComment(9001, 'infrastructure', sanitizePublicPauseDetail(raw), undefined, 9001)
    expect(pauseCommentViolations(body, ['/Users/someone', token])).toEqual([])
    expect(body).toContain('git failed in ~/work')
  })

  test('the same comment rendered from the raw detail is reported', () => {
    const body = renderPauseComment(9001, 'infrastructure', raw, undefined, 9001)
    expect(pauseCommentViolations(body, ['/Users/someone', token])).toEqual([
      'INV-078: the comment carries /Users/someone',
      `INV-078: the comment carries ${token}`,
      'INV-078: the comment carries a verdict line',
      'INV-078: a multi-line detail'
    ])
  })
})
