import { describe, expect, test } from 'bun:test'
import { FINDING_CATEGORIES } from '../../../../packages/log-sdk/src/contract/vocabulary'
import {
  REVIEWER_CATEGORIES,
  parseReviewResult,
  reviewResultJsonSchema,
  type ReviewerRole
} from '../executing/code-reviewer/review-result'

const finding = (extra: Record<string, unknown>) => ({
  severity: 'MINOR',
  file: 'a.ts',
  line: 1,
  description: 'a finding',
  continues: null,
  ...extra
})

const result = (role: ReviewerRole, findings: unknown[]) => ({
  reviewResult: {
    schemaVersion: 1,
    role,
    status: 'completed',
    headSha: 'abc',
    manifestDigest: 'def',
    summary: 'done',
    findings,
    objectiveResults: []
  }
})

const categoriesOf = (value: unknown): unknown[] => {
  const parsed = parseReviewResult(value)
  if (!parsed.ok || parsed.result.status !== 'completed') throw new Error('expected a completed review')
  return parsed.result.findings.map((f) => f.category)
}

describe('a review finding names its category', () => {
  test('a code reviewer finding with a category on its list parses', () => {
    expect(categoriesOf(result('code-reviewer', [finding({ category: 'scope' })]))).toEqual(['scope'])
  })

  test('a security category on a code reviewer finding is rejected, and the other way round', () => {
    expect(parseReviewResult(result('code-reviewer', [finding({ category: 'injection' })])).ok).toBe(false)
    expect(parseReviewResult(result('security-reviewer', [finding({ category: 'scope' })])).ok).toBe(false)
    expect(parseReviewResult(result('code-reviewer', [finding({ category: 'made-up' })])).ok).toBe(false)
  })

  test('a stored result without categories reads each finding as unknown', () => {
    expect(categoriesOf(result('code-reviewer', [finding({}), finding({})]))).toEqual(['unknown', 'unknown'])
  })

  test('each role schema requires the category with that role list only', () => {
    for (const role of ['code-reviewer', 'security-reviewer'] as const) {
      const schema = reviewResultJsonSchema(role) as any
      const completed = schema.properties.reviewResult.anyOf.find((v: any) => v.properties.status.const === 'completed')
      const item = completed.properties.findings.items
      expect(item.required).toContain('category')
      expect(item.properties.category.enum).toEqual([...REVIEWER_CATEGORIES[role]])
    }
  })

  test('every category a reviewer may choose is in the Log vocabulary', () => {
    for (const list of Object.values(REVIEWER_CATEGORIES)) {
      for (const category of list) expect(FINDING_CATEGORIES).toContain(category as never)
    }
  })
})
