import { describe, expect, test } from 'bun:test'
import { completeBody, completeTaskBody, reportOf, shownSummary, unlinkedPreamble } from './pull-request-summary'

const REPORT = 'Closes #9\n\n## Decisions\n\n- keep the list'

const composed = (body: string, summary: string): string => {
  const result = completeTaskBody(body, { title: 'Fix(x): Keep the list', body: `## Summary\n\n${summary}\n` })
  if (!result.ok) throw new Error(result.reason)
  return result.body
}

describe('a summary with a bold label is never read as report', () => {
  for (const summary of ['**Why:** the list is lost.', '**For:** the person who merges.', '**Project**: the list.'])
    test(`composing twice adds nothing and the report holds none of it: ${summary}`, () => {
      const once = composed(REPORT, summary)
      expect(composed(once, summary)).toBe(once)
      expect(reportOf(once)).toBe(REPORT)
      const unlinked = completeBody(once, unlinkedPreamble(once, 'Fix: x'))
      expect(unlinked).toEqual({ ok: true, body: once })
    })

  test('a report field written above the heading is still kept in the report', () => {
    const body = '**For:** a coding agent\n\n# Details for the agents\n\n## Decisions\n\n- x'
    expect(reportOf(body)).toContain('**For:** a coding agent')
  })
})

describe('tildes split by backticks open no fence', () => {
  test.each(['~`~`~', '~~`~', '`~~~`'])('%s', (written) => {
    expect(shownSummary(`${written} the list is kept`)).not.toContain('~~~')
  })
})

describe('an empty folded block is dropped only where the page renders it', () => {
  test.each([
    ['a code span', 'The `<details></details>` element.'],
    ['a code fence', '```\n<details></details>\n```'],
    ['a comment', '<!-- <details></details> -->']
  ])('an example inside %s stays', (_label, example) => {
    const body = composed(`${REPORT}\n\n${example}`, 'The list is kept.')
    expect(body).toContain(example)
  })

  test('a rendered empty block is dropped', () => {
    expect(composed(`${REPORT}\n\n<details></details>\n`, 'The list is kept.')).not.toContain('<details>')
  })
})
