import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { type PlanDraft, draftFingerprint } from '../plan-draft/draft'
import {
  PLAN_REVIEW_QUESTION_VERSION,
  StoredPlanReviewSchema,
  type PlanReview,
  type PlanReviewAnswer,
  type PlanReviewBinding,
  type PlanReviewEvidence,
  type PlanReviewFinding,
  derivePlanVerdict,
  planReviewJsonSchema,
  validatePlanReview
} from './result'

const REVISION = 'a'.repeat(40)

const draft: PlanDraft = {
  schemaVersion: 1,
  tranche: 'demo-v1',
  revision: REVISION,
  reviewQuestionVersion: PLAN_REVIEW_QUESTION_VERSION,
  tasks: [
    { number: 1, issue: null, title: 'First', body: 'Boundary one', labels: [] },
    { number: 2, issue: null, title: 'Second', body: 'Boundary two', labels: [] }
  ],
  scope: [
    { item: 'A reader sees the plan whole', disposition: { kind: 'delivered', task: 1 } },
    { item: 'Nothing is published', disposition: { kind: 'left-out', reason: 'a later plan publishes it' } }
  ]
}

const FILES: Record<string, number> = { 'src/a.ts': 40, 'src/ten.ts': 10, 'src/empty.ts': 0 }
const binding: PlanReviewBinding = { draft, lineCount: (path) => FILES[path] ?? null }

const code = (path = 'src/a.ts', lineStart = 3, lineEnd = lineStart, revision = REVISION): PlanReviewEvidence => ({
  kind: 'code',
  path,
  revision,
  lineStart,
  lineEnd,
  passage: null
})
const scope = (passage = 'A reader sees the plan whole'): PlanReviewEvidence => ({
  kind: 'scope',
  path: null,
  revision: null,
  lineStart: null,
  lineEnd: null,
  passage
})
function answers(): PlanReviewAnswer[] {
  const out: PlanReviewAnswer[] = []
  for (const task of [1, 2]) {
    for (const question of [1, 2, 3, 4, 5] as const) {
      out.push({ question, task, answer: 'holds', evidence: [code(), code('src/a.ts', 1, 40)] })
    }
  }
  out.push({ question: 6, task: null, answer: 'covered', evidence: [scope()] })
  return out
}

function review(overrides: Partial<PlanReview> = {}): PlanReview {
  return {
    schemaVersion: 1,
    draftFingerprint: draftFingerprint(draft),
    questionVersion: PLAN_REVIEW_QUESTION_VERSION,
    revision: REVISION,
    summary: 'Plan reviewed.',
    answers: answers(),
    findings: [],
    confirmations: [],
    ...overrides
  }
}

const wrap = (planReview: unknown) => ({ planReview })
const refusal = (value: unknown) => {
  const result = validatePlanReview(value, binding)
  if (result.ok) throw new Error('expected a refusal')
  return result
}

describe('a valid answer', () => {
  test('is accepted and, with no finding, approves the plan', () => {
    const result = validatePlanReview(wrap(review()), binding)
    expect(result.ok).toBe(true)
    expect(derivePlanVerdict(result)).toEqual({ verdict: 'approved', blocking: [] })
  })

  test('the fingerprint’s value without its prefix is accepted and held as the full fingerprint', () => {
    const value = draftFingerprint(draft).slice('sha256:'.length)
    const result = validatePlanReview(wrap(review({ draftFingerprint: value })), binding)
    if (!result.ok) throw new Error(result.errors.join('; '))
    expect(result.review.draftFingerprint).toBe(draftFingerprint(draft))
  })
})

describe('an answer that is not a review', () => {
  test('a wrong fingerprint is stale', () => {
    const result = refusal(wrap(review({ draftFingerprint: 'sha256:0000' })))
    expect(result.reason).toBe('stale')
    expect(result.errors[0]).toContain('draftFingerprint')
  })

  test('a changed, shortened or otherwise prefixed value is stale', () => {
    const value = draftFingerprint(draft).slice('sha256:'.length)
    const changed = `${value.startsWith('0') ? '1' : '0'}${value.slice(1)}`
    const half = value.slice(0, value.length / 2)
    for (const draftFingerprintGiven of [changed, half, `sha256:${half}`, `sha512:${value}`, `:${value}`]) {
      const result = refusal(wrap(review({ draftFingerprint: draftFingerprintGiven })))
      expect(result.reason).toBe('stale')
      expect(result.errors[0]).toContain('draftFingerprint')
    }
  })

  test('a wrong question version or revision is stale', () => {
    expect(refusal(wrap(review({ questionVersion: '2' }))).reason).toBe('stale')
    expect(refusal(wrap(review({ revision: 'b'.repeat(40) }))).reason).toBe('stale')
  })

  test('a missing task answer is incomplete', () => {
    const result = refusal(wrap(review({ answers: answers().filter((a) => !(a.task === 2 && a.question === 4)) })))
    expect(result.reason).toBe('incomplete')
    expect(result.errors).toEqual(['answers: task 2 has no answer to question 4'])
  })

  test('a missing plan answer, a duplicate answer and an unknown task are incomplete', () => {
    expect(refusal(wrap(review({ answers: answers().filter((a) => a.question !== 6) }))).reason).toBe('incomplete')
    expect(refusal(wrap(review({ answers: [...answers(), ...answers().slice(0, 1)] }))).reason).toBe('incomplete')
    const other = answers().map((a) => (a.task === 2 ? { ...a, task: 9 } : a))
    expect(refusal(wrap(review({ answers: other }))).reason).toBe('incomplete')
  })

  test('an answer without evidence is incomplete', () => {
    const bare = answers().map((a, i) => (i === 0 ? { ...a, evidence: [] } : a))
    expect(refusal(wrap(review({ answers: bare }))).reason).toBe('incomplete')
  })

  test('a location that does not exist is unverified', () => {
    const missing = answers().map((a, i) => (i === 0 ? { ...a, evidence: [code('src/none.ts')] } : a))
    const result = refusal(wrap(review({ answers: missing })))
    expect(result.reason).toBe('unverified')
    expect(result.errors[0]).toContain('src/none.ts does not exist')
  })

  test('a line past the end of the file is unverified', () => {
    const past = answers().map((a, i) => (i === 0 ? { ...a, evidence: [code('src/a.ts', 38, 41)] } : a))
    expect(refusal(wrap(review({ answers: past }))).reason).toBe('unverified')
  })

  test('an empty file is cited as line 1 to 1, and no other range past a file’s end passes', () => {
    const citing = (evidence: PlanReviewEvidence) =>
      wrap(review({ answers: answers().map((a, i) => (i === 0 ? { ...a, evidence: [evidence] } : a)) }))
    expect(validatePlanReview(citing(code('src/empty.ts', 1, 1)), binding).ok).toBe(true)
    for (const evidence of [
      code('src/empty.ts', 1, 2),
      code('src/empty.ts', 2, 2),
      code('src/ten.ts', 11, 11),
      code('src/none.ts', 1, 1)
    ]) {
      expect(refusal(citing(evidence)).reason).toBe('unverified')
    }
  })

  test('a code location read at another revision, or with an inverted range, is unverified', () => {
    for (const evidence of [code('src/a.ts', 3, 3, 'b'.repeat(40)), code('src/a.ts', 9, 2)]) {
      const bad = answers().map((a, i) => (i === 0 ? { ...a, evidence: [evidence] } : a))
      expect(refusal(wrap(review({ answers: bad }))).reason).toBe('unverified')
    }
  })

  test('a location outside the captured revision tree is unverified', () => {
    for (const path of ['/etc/passwd', '../outside.ts', 'src/../../x.ts']) {
      const bad = answers().map((a, i) => (i === 0 ? { ...a, evidence: [code(path)] } : a))
      const result = refusal(wrap(review({ answers: bad })))
      expect(result.reason).toBe('unverified')
      expect(result.errors[0]).toContain('not a path inside the captured revision')
    }
  })

  test('a foreign scope passage is unverified', () => {
    const foreign = answers().map((a) => (a.question === 6 ? { ...a, evidence: [scope('something never agreed')] } : a))
    const result = refusal(wrap(review({ answers: foreign })))
    expect(result.reason).toBe('unverified')
    expect(result.errors[0]).toContain('not a passage of the draft')
  })

  test('a scope passage too short to be a quotation is unverified', () => {
    const short = answers().map((a) => (a.question === 6 ? { ...a, evidence: [scope('plan')] } : a))
    expect(refusal(wrap(review({ answers: short }))).reason).toBe('unverified')
  })

  test('a passage of a left-out reason is a passage of the agreed scope', () => {
    const ok = answers().map((a) => (a.question === 6 ? { ...a, evidence: [scope('a later plan')] } : a))
    expect(validatePlanReview(wrap(review({ answers: ok })), binding).ok).toBe(true)
  })

  test('a passage of the document the plan was cut from is a passage of the agreed scope', () => {
    const cut: PlanDraft = { ...draft, scopeDocument: 'A reader sees the plan whole.\nThe plan prints\nat night.' }
    const quoted = answers().map((a) =>
      a.question === 6 ? { ...a, evidence: [scope('The plan prints at night')] } : a
    )
    const answer = wrap(review({ answers: quoted, draftFingerprint: draftFingerprint(cut) }))
    expect(validatePlanReview(answer, { ...binding, draft: cut }).ok).toBe(true)
    expect(refusal(wrap(review({ answers: quoted }))).reason).toBe('unverified')
  })

  test('evidence missing the fields of its kind is unverified', () => {
    const bad = answers().map((a, i) => (i === 0 ? { ...a, evidence: [{ ...code(), lineEnd: null }] } : a))
    expect(refusal(wrap(review({ answers: bad }))).reason).toBe('unverified')
  })

  test('a finding outside the six questions is malformed', () => {
    const finding = {
      question: 7,
      task: 1,
      kind: 'blocking',
      evidence: [code()],
      resolution: 'fix it',
      needsPerson: false
    }
    expect(refusal(wrap(review({ findings: [finding as never] }))).reason).toBe('malformed')
  })

  test('a finding on a task the draft lacks, or on question 6 naming a task, is rejected', () => {
    const base = { kind: 'note' as const, evidence: [code()], resolution: 'fix it', needsPerson: false }
    expect(refusal(wrap(review({ findings: [{ ...base, question: 1, task: 9 }] }))).reason).toBe('rejected')
    expect(refusal(wrap(review({ findings: [{ ...base, question: 6, task: 1 }] }))).reason).toBe('rejected')
    expect(refusal(wrap(review({ findings: [{ ...base, question: 1, task: null }] }))).reason).toBe('rejected')
  })

  test('a finding with no evidence is rejected', () => {
    const finding: PlanReviewFinding = {
      question: 2,
      task: 1,
      kind: 'note',
      evidence: [],
      resolution: 'fix it',
      needsPerson: false
    }
    expect(refusal(wrap(review({ findings: [finding] }))).reason).toBe('rejected')
  })

  test('a verdict field, a bare root and a field outside the schema are malformed', () => {
    expect(refusal(wrap({ ...review(), verdict: 'approved' })).reason).toBe('malformed')
    expect(refusal(review()).reason).toBe('malformed')
    expect(refusal(null).reason).toBe('malformed')
  })

  test('is never approval', () => {
    expect(derivePlanVerdict(validatePlanReview(wrap({ ...review(), verdict: 'approved' }), binding)).verdict).toBe(
      'not_approved'
    )
  })
})

describe('the verdict', () => {
  const finding = (kind: 'blocking' | 'note'): PlanReviewFinding => ({
    question: 3,
    task: 1,
    kind,
    evidence: [code()],
    resolution: 'cite a producer task',
    needsPerson: false
  })

  test('a blocking finding means not approved, and names it', () => {
    const verdict = derivePlanVerdict(validatePlanReview(wrap(review({ findings: [finding('blocking')] })), binding))
    expect(verdict.verdict).toBe('not_approved')
    expect(verdict.blocking).toHaveLength(1)
  })

  test('notes alone still approve', () => {
    const verdict = derivePlanVerdict(validatePlanReview(wrap(review({ findings: [finding('note')] })), binding))
    expect(verdict).toEqual({ verdict: 'approved', blocking: [] })
  })
})

describe('the marker of a finding that needs a person', () => {
  const finding: Omit<PlanReviewFinding, 'needsPerson'> = {
    question: 5,
    task: 1,
    kind: 'blocking',
    evidence: [code()],
    resolution: 'decide who may export'
  }

  test('an answer sets it on every finding', () => {
    expect(validatePlanReview(wrap(review({ findings: [{ ...finding, needsPerson: true }] })), binding).ok).toBe(true)
    expect(refusal(wrap(review({ findings: [finding as never] }))).reason).toBe('malformed')
  })

  test('a stored round without it still reads', () => {
    expect(StoredPlanReviewSchema.safeParse(review({ findings: [finding as never] })).success).toBe(true)
  })
})

describe("a round's schema and the validator name a confirmed finding the same way", () => {
  type Confirmations = { maxItems?: number; items: { properties: { finding: { enum?: string[] } } } }
  const confirmationsOf = (schema: Record<string, unknown>) =>
    (schema as { properties: { planReview: { properties: { confirmations: Confirmations } } } }).properties.planReview
      .properties.confirmations
  const asking = (openFindings: string[]): PlanReviewBinding => ({ ...binding, scope: { tasks: [1, 2], openFindings } })
  const confirmation = (finding: string) => ({ finding, status: 'resolved' as const, evidence: [code()] })

  test('an asked id is among the allowed values and passes the validator', () => {
    const allowed = confirmationsOf(planReviewJsonSchema(['f-1'])).items.properties.finding.enum
    expect(allowed).toEqual(['f-1'])
    const result = validatePlanReview(wrap(review({ confirmations: [confirmation('f-1')] })), asking(['f-1']))
    expect(result.ok).toBe(true)
  })

  test('an id followed by other text is outside the allowed values and refused by the validator', () => {
    const named = 'f-1 — the task names no test'
    const allowed = confirmationsOf(planReviewJsonSchema(['f-1'])).items.properties.finding.enum
    expect(allowed).not.toContain(named)
    const result = validatePlanReview(wrap(review({ confirmations: [confirmation(named)] })), asking(['f-1']))
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe('incomplete')
      expect(result.errors).toContain(`confirmations.0: finding ${named} is not one this round asked to confirm`)
    }
  })

  test('with nothing to confirm, an empty confirmations list fits the schema and passes the validator', () => {
    const confirmations = confirmationsOf(planReviewJsonSchema([]))
    expect(confirmations.maxItems).toBe(0)
    expect(confirmations.items.properties.finding.enum).toBeUndefined()
    const empty = review({ confirmations: [] })
    expect(empty.confirmations.length).toBeLessThanOrEqual(confirmations.maxItems ?? Number.POSITIVE_INFINITY)
    expect(validatePlanReview(wrap(empty), binding).ok).toBe(true)
    expect(validatePlanReview(wrap(empty), asking([])).ok).toBe(true)
  })
})

test('a required answer count bounds the answers array', () => {
  expect(planReviewJsonSchema(undefined, 76)).toMatchObject({
    properties: {
      planReview: { properties: { answers: { type: 'array', minItems: 76, maxItems: 76 } } }
    }
  })
})

describe('the seat files', () => {
  const folder = join(import.meta.dir, '../../thinking/plan-reviewer')

  test('output.schema.json is the schema the module generates, one root key, no verdict', () => {
    const onDisk = JSON.parse(readFileSync(join(folder, 'output.schema.json'), 'utf8'))
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(planReviewJsonSchema())))
    expect(Object.keys(onDisk.properties)).toEqual(['planReview'])
    expect(JSON.stringify(onDisk)).not.toContain('verdict')
  })

  test('every object in the schema is closed and requires every property (strict structured output)', () => {
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) walk(item)
        return
      }
      if (node === null || typeof node !== 'object') return
      const o = node as Record<string, unknown>
      if (o.type === 'object') {
        expect(o.additionalProperties).toBe(false)
        expect(o.required).toEqual(Object.keys(o.properties as object))
      }
      Object.values(o).forEach(walk)
    }
    walk(planReviewJsonSchema())
  })

  test('the grants hold no shell, no write, no network and no tool', () => {
    const grants = parse(readFileSync(join(folder, 'grants.yaml'), 'utf8'))
    expect(grants.capabilities.write_files).toBe('deny')
    expect(grants.capabilities.network).toEqual([])
    expect(grants.capabilities.web_fetch).toBe('deny')
    expect(grants.capabilities.web_search).toBe('deny')
    expect(grants.capabilities.subagents).toBe('deny')
    expect(grants.mcp_tools).toEqual({})
  })

  test('the doctrine states the six questions and the version', () => {
    const doctrine = readFileSync(join(folder, 'doctrine.md'), 'utf8')
    for (const name of ['Inputs', 'Proof', 'Facts', 'Relations', 'Intent', 'Coverage'])
      expect(doctrine).toContain(`**${name}`)
    expect(doctrine).toContain('version 1 of the questions')
  })
})
