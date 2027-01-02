import { describe, expect, test } from 'bun:test'
import type { StagedFile } from '../read-only-session/stage'
import { type ComparisonBinding, type ItemAnswer, validateComparison } from './answer'

const PLAN_LINES = ['Show a greeting on the first page.', 'Add a farewell to every page.']
const DOCUMENT = `Add a greeting.\n${PLAN_LINES.join('\n')}\n`

const FILES: Record<string, string> = {
  'src/greet.ts': 'export function greet() {\n  return "hello"\n}\n',
  'docs/greet.md': '# Greeting\n\nThe greeting says goodbye, and it\nnever repeats.\n',
  'docs/plan.md': `# The plan\n\n${DOCUMENT}`,
  'docs/plan-edited.md': `# The plan\n\nStatus: done.\n\n- [x] ${PLAN_LINES[0]}\n- [x] ${PLAN_LINES[1]}\n`,
  'docs/status.md': 'Add a greeting.\n\nThe pages are served.\n',
  'docs/passwords.md': '# Passwords\n\n- The service never stores passwords. It keeps a hash\n  of each one.\n',
  'README.md': 'The greeting is done.\n',
  '.changeset/greet.md': 'Adds a greeting.\n',
  'src/greet.test.ts': 'test()\n',
  'tests/notes.md': 'The greeting says hello.\n',
  'empty.ts': '',
  'comparison-inputs/document.md': DOCUMENT
}

const binding: ComparisonBinding = {
  items: ['I1', 'I2'],
  decisions: new Set(['D1']),
  document: DOCUMENT,
  readFile: (path): StagedFile | null => {
    const text = FILES[path]
    return text === undefined ? null : { path, text }
  }
}

const code = { path: 'src/greet.ts', lineStart: 1, lineEnd: 3, shows: 'The greeting is returned.' }
const spec = { path: 'docs/greet.md', lineStart: 3, lineEnd: 4, shows: 'The spec describes the greeting.' }

const entry = (item: string, answer: ItemAnswer['answer'], over: Partial<ItemAnswer> = {}): ItemAnswer => ({
  item,
  answer,
  code: null,
  spec: null,
  decision: null,
  reason: null,
  ...over
})

const built = (item: string, over: Partial<ItemAnswer> = {}) => entry(item, 'built', { code, spec, ...over })
const missing = (item: string) => entry(item, 'missing', { reason: 'Searched src for a farewell.' })

const check = (items: ItemAnswer[], more: { falseSentences?: unknown[]; extraItems?: unknown[] } = {}) =>
  validateComparison({ comparison: { schemaVersion: 1, items, falseSentences: [], extraItems: [], ...more } }, binding)

const refusal = (result: ReturnType<typeof check>) => {
  if (result.ok) throw new Error('the answer was accepted')
  return { reason: result.reason, detail: result.errors.join('; ') }
}

describe('one answer for each item', () => {
  test('one answer for each item is accepted', () => {
    expect(check([built('I1'), missing('I2')]).ok).toBe(true)
  })

  test('a missing item makes the comparison unfinished and names it', () => {
    expect(refusal(check([built('I1')]))).toEqual({ reason: 'incomplete', detail: 'item I2 has no answer' })
  })

  test('a doubled item makes the comparison unfinished and names it', () => {
    expect(refusal(check([built('I1'), missing('I2'), missing('I1')]))).toEqual({
      reason: 'incomplete',
      detail: 'item I1 has 2 answers'
    })
  })

  test('an item that is not in the list is refused', () => {
    expect(refusal(check([built('I1'), missing('I2'), missing('I9')])).detail).toBe('item I9 is not in the list')
  })
})

describe('what each answer names', () => {
  const second = missing('I2')

  test('each of the five answers with what it needs is accepted', () => {
    for (const first of [
      built('I1'),
      entry('I1', 'built-not-in-spec', { code }),
      entry('I1', 'changed-on-purpose', { decision: 'D1' }),
      missing('I1'),
      entry('I1', 'not-sure', { reason: 'The page is built on a server that is not here.' })
    ]) {
      expect(check([first, second]).ok).toBe(true)
    }
  })

  test.each([
    ['built without a code place', built('I1', { code: null }), 'needs code'],
    ['built without a spec place', built('I1', { spec: null }), 'needs spec'],
    ['built-not-in-spec without a code place', entry('I1', 'built-not-in-spec'), 'needs code'],
    ['changed-on-purpose without a decision', entry('I1', 'changed-on-purpose'), 'needs decision'],
    ['missing without a reason', entry('I1', 'missing'), 'needs reason'],
    ['not-sure without a reason', entry('I1', 'not-sure', { reason: '  ' }), 'needs reason'],
    ['a place that says nothing', built('I1', { code: { ...code, shows: ' ' } }), 'says nothing'],
    ['missing with a place', entry('I1', 'missing', { reason: 'r', code }), 'carries no code']
  ])('%s is refused', (_name, first, detail) => {
    const refused = refusal(check([first, second]))
    expect(refused.reason).toBe('incoherent')
    expect(refused.detail).toContain(detail)
  })

  test.each([
    ['a line range past the end of a file', built('I1', { code: { ...code, lineEnd: 4 } }), 'past the file'],
    ['a file that is not there', built('I1', { code: { ...code, path: 'src/none.ts' } }), 'not a file'],
    ['an empty file', built('I1', { code: { ...code, path: 'empty.ts', lineEnd: 1 } }), 'holds no line'],
    [
      'a handed file given as a spec',
      built('I1', { spec: { ...spec, path: 'comparison-inputs/document.md', lineStart: 1, lineEnd: 1 } }),
      'handed file'
    ],
    ['the approved document as a spec', built('I1', { spec: { ...spec, path: 'docs/plan.md' } }), 'approved document'],
    [
      'a change note as a spec',
      built('I1', { spec: { ...spec, path: '.changeset/greet.md', lineStart: 1, lineEnd: 1 } }),
      'change note'
    ],
    [
      'a test as a spec',
      built('I1', { spec: { ...spec, path: 'tests/notes.md', lineStart: 1, lineEnd: 1 } }),
      'test file'
    ],
    ['code as a spec', built('I1', { spec: code }), 'is no spec'],
    [
      'an edited copy of the approved document as a spec',
      built('I1', { spec: { ...spec, path: 'docs/plan-edited.md', lineStart: 3, lineEnd: 3 } }),
      'copy of the approved document'
    ],
    [
      'a spec passage that stands in the approved document',
      built('I1', { spec: { ...spec, path: 'docs/status.md', lineStart: 1, lineEnd: 1 } }),
      'stands in the approved document'
    ],
    ['a document as code', built('I1', { code: spec }), 'is a document, not code'],
    [
      'a README as code',
      entry('I1', 'built-not-in-spec', { code: { ...code, path: 'README.md', lineEnd: 1 } }),
      'is a document, not code'
    ],
    [
      'a test as code',
      entry('I1', 'built-not-in-spec', { code: { ...code, path: 'src/greet.test.ts', lineEnd: 1 } }),
      'is a test file, not code'
    ],
    ['a decision that was not handed over', entry('I1', 'changed-on-purpose', { decision: 'D7' }), 'not handed over']
  ])('%s is refused', (_name, first, detail) => {
    const refused = refusal(check([first, second]))
    expect(refused.reason).toBe('unverified')
    expect(refused.detail).toContain(detail)
  })
})

describe('a spec sentence called false', () => {
  const items = [built('I1'), missing('I2')]
  const claim = (sentence: string) => ({ falseSentences: [{ spec: 'docs/greet.md', sentence, code }] })

  test('a sentence that stands in the spec, also over two lines, is accepted with its place', () => {
    const result = check(items, claim('The greeting says goodbye, and it never repeats.'))
    expect(result.ok && result.comparison.falseSentences[0]?.code).toEqual(code)
  })

  test('a sentence that does not stand in the spec is refused', () => {
    const refused = refusal(check(items, claim('The greeting says hello.')))
    expect(refused).toEqual({
      reason: 'unverified',
      detail: 'falseSentences.0: the sentence does not stand whole in docs/greet.md'
    })
  })

  const quoting = (sentence: string) =>
    check(items, { falseSentences: [{ spec: 'docs/passwords.md', sentence, code }] })

  test.each([
    'The service never stores passwords.',
    'The service never stores passwords',
    'It keeps a hash of each one.',
    'Passwords'
  ])('a whole sentence or heading is accepted: %s', (sentence) => {
    expect(quoting(sentence).ok).toBe(true)
  })

  test.each(['stores passwords', 'stores passwords.', 'The service never stores', 'a'])(
    'a part cut out of a sentence is refused: %s',
    (sentence) => {
      expect(refusal(quoting(sentence)).detail).toContain('does not stand whole')
    }
  )
})

describe('an extra item', () => {
  const items = [built('I1'), missing('I2')]

  test('is accepted as a quote of the document', () => {
    expect(check(items, { extraItems: [{ quote: 'Add a farewell to every page.' }] }).ok).toBe(true)
  })

  test('is refused when the document does not hold it', () => {
    expect(refusal(check(items, { extraItems: [{ quote: 'Add a logo.' }] })).detail).toContain('does not stand')
  })
})
