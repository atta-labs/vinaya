import { describe, expect, it } from 'vitest'
import {
  checkIssueSummary,
  checkKnownIssueSections,
  ISSUE_SECTIONS,
  RATIONALE_FIELD_SPECS,
  summaryOf,
  withoutSummary
} from './issue-sections'

const RATIONALE = '**Boundary** — Do the thing.\n\n**Traps to avoid** — Do NOT skip the test.\n'

describe('checkKnownIssueSections', () => {
  it('refuses an unlisted level-two heading by name, printing the known headings and the two places for the content', () => {
    const r = checkKnownIssueSections(
      `## Objectives\n\nO1. x\n\n## Planner's rationale\n\n${RATIONALE}\n## Developer notes\n\nstuff\n`
    )
    expect(r.status).toBe('fail')
    expect(r.errors.length).toBe(1)
    const [message] = r.errors as [string]
    expect(message).toContain('`## Developer notes`')
    for (const s of ISSUE_SECTIONS) expect(message).toContain(`\`## ${s.heading}\``)
    expect(message).toContain('rationale field')
    expect(message).toContain('listed under `## Documentation`')
  })

  it('accepts a level-two heading that appears only inside a fenced block', () => {
    const body = `## Objectives\n\nO1. x\n\n\`\`\`md\n## Developer notes\n\`\`\`\n\n${RATIONALE}`
    expect(checkKnownIssueSections(body).status).toBe('pass')
  })

  it('accepts the rationale section under whatever heading it carries', () => {
    for (const heading of ["Planner's rationale", 'Task Issue — Planner rationale', 'Why this shape']) {
      expect(checkKnownIssueSections(`## ${heading}\n\n${RATIONALE}`).status).toBe('pass')
    }
  })

  it('accepts a level-two heading that is itself a rationale field label', () => {
    expect(checkKnownIssueSections('## Boundary\n\nDo the thing.\n').status).toBe('pass')
  })

  it.each(['Premises', 'Origin', 'Check decisions', 'Covering checks'])('accepts `## %s`', (heading) => {
    expect(checkKnownIssueSections(`## ${heading}\n\ncontent\n`).status).toBe('pass')
  })

  it('matches a heading without regard to letter case, and ignores level-three headings', () => {
    expect(checkKnownIssueSections('## TEST PLAN\n\nx\n\n### Developer notes\n\ny\n').status).toBe('pass')
  })

  it('marks every entry carried or staying on the Issue, and the checks sections as carried', () => {
    for (const s of ISSUE_SECTIONS) {
      expect(['carried', 'stays-on-issue']).toContain(s.disposition)
      expect(s.disposition === 'carried').toBe(s.briefPart !== undefined)
    }
    const staying = ISSUE_SECTIONS.filter((s) => s.disposition === 'stays-on-issue').map((s) => s.heading)
    expect(staying).toEqual(['Summary', 'Origin'])
    for (const heading of ['Check decisions', 'Covering checks']) {
      const entry = ISSUE_SECTIONS.find((s) => s.heading === heading)
      expect(entry?.disposition).toBe('carried')
      expect(entry?.briefPart).toBe('## Check decisions')
    }
  })

  it('lists the eight rationale fields', () => {
    expect(RATIONALE_FIELD_SPECS.length).toBe(8)
  })
})

const withSummary = (summary: string): string =>
  `**Tier:** 1\n\n## Summary\n\n${summary}\n\n## Objectives\n\nO1. x\n\n## Planner's rationale\n\n${RATIONALE}`
const words = (n: number): string => Array.from({ length: n }, () => 'word').join(' ')

describe('checkIssueSummary', () => {
  it('accepts a body with a Summary as a known section', () => {
    const body = withSummary('You can now save the list.')
    expect(checkKnownIssueSections(body).errors).toEqual([])
    expect(checkIssueSummary(body).errors).toEqual([])
  })

  it('passes 80 words and refuses 81 with the count', () => {
    expect(checkIssueSummary(withSummary(words(80))).status).toBe('pass')
    expect(checkIssueSummary(withSummary(words(81))).errors).toEqual([
      'issue-validation Summary: the `## Summary` section has 81 words, and at most 80 are allowed.'
    ])
  })

  it('refuses an empty Summary', () => {
    expect(checkIssueSummary(withSummary('')).errors).toEqual([
      'issue-validation Summary: the `## Summary` section is empty.'
    ])
  })

  it.each([
    ['a heading', 'Text.\n\n### Details\n\nMore.'],
    ['a heading', 'Details\n---'],
    ['a list', 'Text:\n\n- one\n- two'],
    ['a list', '1. one\n2. two'],
    ['a code block', 'Text.\n\n```\nrun\n```'],
    ['a code block', '    run this'],
    ['an HTML comment', 'Text. <!-- note -->']
  ])('refuses %s by name: %j', (kind, summary) => {
    expect(checkIssueSummary(withSummary(summary)).errors).toEqual([
      `issue-validation Summary: the \`## Summary\` section holds ${kind}; write it as plain sentences.`
    ])
  })

  it('accepts wrapped sentences, a line that starts with a number, and a rule before the next section', () => {
    const summary = 'The list is kept for\n30. That is the number of days.\n\nYou do nothing.\n\n---'
    expect(checkIssueSummary(withSummary(summary)).errors).toEqual([])
  })

  it('passes a body without the section, and leaves it whole', () => {
    const body = `## Objectives\n\nO1. x\n\n${RATIONALE}`
    expect(checkIssueSummary(body).status).toBe('pass')
    expect(summaryOf(body)).toBeNull()
    expect(withoutSummary(body)).toBe(body)
  })

  it('leaves alone the rationale section written under that heading, as it was accepted before', () => {
    const body = `## Summary\n\n${RATIONALE}\n- a list\n`
    expect(checkKnownIssueSections(body).status).toBe('pass')
    expect(checkIssueSummary(body).status).toBe('pass')
    expect(withoutSummary(body)).toBe(body)
  })

  it('reads the text and removes exactly the section, whatever the line endings', () => {
    const body = withSummary('You can now save the list.').replace(/\n/g, '\r\n')
    expect(summaryOf(body)).toBe('You can now save the list.')
    expect(withoutSummary(body)).toBe(body.replace('## Summary\r\n\r\nYou can now save the list.\r\n\r\n', ''))
  })
})

describe('checkIssueSummary on a new task', () => {
  const NONE = 'issue-validation Summary: a new task needs a `## Summary` section, and the body shows a reader none.'
  const of = (body: string) => checkIssueSummary(body, { newTask: true }).errors
  const bare = `## Objectives\n\nO1. x\n\n${RATIONALE}`

  it('accepts one plain Summary at the word limit and refuses one word more', () => {
    expect(of(withSummary(words(80)))).toEqual([])
    expect(of(withSummary(words(81)))).toEqual([
      'issue-validation Summary: the `## Summary` section has 81 words, and at most 80 are allowed.'
    ])
  })

  it.each([
    ['no section', bare],
    ['a fenced section', `\`\`\`\n## Summary\n\nText.\n\`\`\`\n\n${bare}`],
    ['a folded section', `<details>\n## Summary\n\nText.\n</details>\n\n${bare}`],
    ['a commented section', `<!--\n## Summary\n\nText.\n-->\n\n${bare}`],
    ['the rationale under that heading', `## Summary\n\n${RATIONALE}`]
  ])('refuses %s as missing', (_name, body) => {
    expect(of(body)).toEqual([NONE])
  })

  it('refuses two sections, an empty one and folded or hidden text', () => {
    expect(of(`## Summary\n\nOne.\n\n${withSummary('Two.')}`)).toEqual([
      'issue-validation Summary: the body has 2 `## Summary` sections; a new task has exactly one.'
    ])
    expect(of(withSummary(''))).toEqual(['issue-validation Summary: the `## Summary` section is empty.'])
    expect(of(withSummary('<details>\n\nText.\n\n</details>'))).toEqual([
      'issue-validation Summary: the `## Summary` section holds a folded block; write it as plain sentences.'
    ])
    expect(of(withSummary('<!-- Text. -->'))).toContain(
      'issue-validation Summary: the `## Summary` section shows a reader no text.'
    )
  })
})
