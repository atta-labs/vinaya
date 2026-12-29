import { describe, expect, test } from 'bun:test'
import {
  CAUSE_KINDS,
  CHANGE_TYPES,
  type Investigation,
  type InvestigationBinding,
  investigationJsonSchema,
  validateInvestigation
} from './answer'

const binding: InvestigationBinding = {
  handed: new Map([['run-1', new Set(['evt-1', 'span-2'])]]),
  handedFolders: ['log-records'],
  lineCount: (path) => (path === 'src/a.ts' ? 10 : path === 'src/empty.ts' ? 0 : null)
}

const record = (over: object = {}) => ({
  kind: 'record' as const,
  runId: 'run-1',
  recordId: 'evt-1',
  path: null,
  lineStart: null,
  lineEnd: null,
  shows: 'the refusal',
  ...over
})
const code = (over: object = {}) => ({
  kind: 'code' as const,
  runId: null,
  recordId: null,
  path: 'src/a.ts',
  lineStart: 2,
  lineEnd: 4,
  shows: 'the check',
  ...over
})
const established = (over: Partial<Investigation> = {}): Investigation => ({
  schemaVersion: 1,
  established: true,
  cause: 'the brief names no file',
  kind: 'team-tuning',
  change: { type: 'instructions', description: 'name the file' },
  expectedEffect: 'fewer refusals',
  missingEvidence: null,
  against: [],
  citations: [record(), code()],
  ...over
})
const open = (over: Partial<Investigation> = {}): Investigation => ({
  schemaVersion: 1,
  established: false,
  cause: null,
  kind: null,
  change: null,
  expectedEffect: null,
  missingEvidence: 'the round log of run-2',
  against: ['the count is low'],
  citations: [],
  ...over
})
const check = (answer: unknown) => validateInvestigation({ investigation: answer }, binding)

describe('the closed lists', () => {
  test('hold exactly the agreed kinds and change types', () => {
    expect([...CAUSE_KINDS]).toEqual(['team-tuning', 'vinaya-defect'])
    expect([...CHANGE_TYPES]).toEqual(['instructions', 'check', 'setting', 'role', 'workflow', 'report-to-vinaya'])
  })
  test('the provider schema has one root key and carries the change types', () => {
    const schema = investigationJsonSchema() as { required: string[] }
    expect(schema.required).toEqual(['investigation'])
    expect(JSON.stringify(schema)).toContain('report-to-vinaya')
  })
})

describe('an established cause', () => {
  test('with real citations is accepted', () => {
    expect(check(established()).ok).toBe(true)
  })
  test('a record named by its span id is accepted', () => {
    expect(check(established({ citations: [record({ recordId: 'span-2' })] })).ok).toBe(true)
  })
  test('with no citation is refused', () => {
    const v = check(established({ citations: [] }))
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toBe('incoherent')
  })
  test('without its change, kind or effect is refused', () => {
    for (const over of [{ change: null }, { kind: null }, { expectedEffect: null }, { missingEvidence: 'x' }]) {
      const v = check(established(over))
      expect(v.ok).toBe(false)
      if (!v.ok) expect(v.reason).toBe('incoherent')
    }
  })
  test('a kind or change type outside the closed lists is malformed', () => {
    const kind = check(established({ kind: 'other' as never }))
    expect(kind.ok ? 'accepted' : kind.reason).toBe('malformed')
    const change = check(established({ change: { type: 'rewrite' as never, description: 'x' } }))
    expect(change.ok ? 'accepted' : change.reason).toBe('malformed')
  })
})

describe('a cause not established', () => {
  test('without a change is accepted', () => {
    expect(check(open()).ok).toBe(true)
  })
  test('with a change is refused', () => {
    const v = check(open({ change: { type: 'check', description: 'x' } }))
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toBe('incoherent')
  })
  test('naming no missing evidence is refused', () => {
    expect(check(open({ missingEvidence: null })).ok).toBe(false)
  })
})

describe('citations', () => {
  const refused = (citations: unknown[]): string[] => {
    const v = check(established({ citations: citations as never }))
    expect(v.ok).toBe(false)
    return v.ok ? [] : v.errors
  }
  test('a run that was not handed over', () => {
    expect(refused([record({ runId: 'run-9' })])[0]).toContain('not handed')
  })
  test('a record that was not handed over', () => {
    expect(refused([record({ recordId: 'evt-9' })])[0]).toContain('not one of the records')
  })
  test('a file that is missing', () => {
    expect(refused([code({ path: 'src/none.ts' })])[0]).toContain('not a file')
  })
  test('a range past the end of the file', () => {
    expect(refused([code({ lineEnd: 11 })])[0]).toContain('past the file')
  })
  test('an empty file is cited as line 1 to 1 only', () => {
    const empty = (lineStart: number, lineEnd: number) => code({ path: 'src/empty.ts', lineStart, lineEnd })
    expect(check(established({ citations: [empty(1, 1)] as never })).ok).toBe(true)
    expect(refused([empty(1, 2)])[0]).toContain('past the file')
    expect(refused([empty(2, 2)])[0]).toContain('past the file')
  })
  test('a reversed range', () => {
    expect(refused([code({ lineStart: 5, lineEnd: 3 })])[0]).toContain('not a line range')
  })
  test('a handed record file, however spelled', () => {
    for (const path of ['log-records/01-run-1.jsonl', './log-records/01-run-1.jsonl']) {
      expect(refused([code({ path })])[0]).toContain('is a handed file')
    }
    expect(refused([code({ path: 'src/../log-records/x' })]).length).toBeGreaterThan(0)
  })
  test('a path outside the commit', () => {
    expect(refused([code({ path: '/etc/passwd' })])[0]).toContain('not a path inside')
    expect(refused([code({ path: '../a.ts' })])[0]).toContain('not a path inside')
  })
  test('a citation mixing both forms', () => {
    expect(refused([record({ path: 'src/a.ts' })]).length).toBeGreaterThan(0)
    expect(refused([code({ runId: 'run-1' })]).length).toBeGreaterThan(0)
  })
  test('a citation of a cause not established is checked too', () => {
    const v = check(open({ citations: [record({ recordId: 'evt-9' })] }))
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.reason).toBe('unverified')
  })
})
