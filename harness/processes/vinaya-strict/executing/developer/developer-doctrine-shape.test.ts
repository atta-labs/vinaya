import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  countWords,
  extractShortVersion,
  ROLE_BLOCKS,
  SHORT_VERSION_MAX_WORDS,
  SHORT_VERSION_MIN_WORDS
} from '../../tools/docs/published-prose'
import { resolveDoctrineRoot } from '../../tools/doctrine/resolve-doctrine'
import { doctrineSource } from '../../tools/doctrine/doctrine-map'
import {
  assembleDeveloperDoctrine,
  DEVELOPER_CHECKLIST_HEADINGS,
  extractDeveloperSection
} from '../../loops/dev-review/driver/developer-dispatch'

/**
 * The shape of the Developer doctrine that the dispatch driver and the
 * published-prose gate both read. The driver prepends the role file's short
 * version and the reference's two checklist sections to every fresh
 * developer session, extracting each by its exact heading; an absent heading
 * injects nothing, silently. These assertions make a later edit that empties
 * or renames one of them fail here instead.
 */

const root = resolveDoctrineRoot()

function doctrineFile(...segments: string[]): string {
  if (root === null) throw new Error('no doctrine root resolves from this checkout')
  return readFileSync(join(root, ...segments), 'utf8')
}

const roleFile = doctrineFile(doctrineSource('roles/developer.md'))
const reference = doctrineFile(doctrineSource('roles/developer/reference.md'))

describe('the developer role file short version', () => {
  const short = extractShortVersion(roleFile) ?? ''

  it('exists and sits inside the published word range', () => {
    expect(short.length).toBeGreaterThan(0)
    const words = countWords(short)
    expect(words).toBeGreaterThanOrEqual(SHORT_VERSION_MIN_WORDS)
    expect(words).toBeLessThanOrEqual(SHORT_VERSION_MAX_WORDS)
  })

  it('carries its four bold-led blocks, in order', () => {
    const positions = ROLE_BLOCKS.map((block) => short.indexOf(`**${block}`))
    for (const at of positions) expect(at).toBeGreaterThanOrEqual(0)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
  })
})

describe('the developer reference checklist sections', () => {
  it('carries both headings the driver injects, each with a body', () => {
    const lines = reference.split('\n').map((line) => line.trim())
    for (const heading of DEVELOPER_CHECKLIST_HEADINGS) {
      expect(lines).toContain(`## ${heading}`)
      expect(extractDeveloperSection(reference, heading).length).toBeGreaterThan(0)
    }
  })

  it('states the version 2 test-run rule in the injected verification section, scoped to that flow', () => {
    const section = extractDeveloperSection(reference, 'Verification before reporting done')
    expect(section).toContain('version 2) only')
    expect(section).toContain('-t "<the case\'s name>"')
    expect(section).toContain('under the scratch folder the prompt names')
    expect(section).not.toContain('TMPDIR')
    expect(section).not.toContain('--rerun-each')
    expect(section).toContain('asks for no repetition')
  })

  it('defines an irreconcilable contradiction by a protected path or an objectives change, never a path outside the Surface', () => {
    const start = reference.indexOf('**What "contradicts the code irreconcilably" means.**')
    expect(start).toBeGreaterThanOrEqual(0)
    const paragraph = reference.slice(start, reference.indexOf('\n', start))
    expect(paragraph).toContain('only when the fix needs a protected administrative path the Surface does not cover')
    expect(paragraph).toContain("a change of the task's objectives")
    expect(paragraph).toContain('no question asked')
    expect(paragraph).toContain('beyond-Surface block')
    expect(paragraph).not.toContain('needs a path outside the Surface')
  })

  it('assembles into the injected block with the short version and both sections', () => {
    const assembled = assembleDeveloperDoctrine(extractShortVersion(roleFile), reference) ?? ''
    expect(assembled).toContain('**You own**')
    for (const heading of DEVELOPER_CHECKLIST_HEADINGS) expect(assembled).toContain(`## ${heading}\n\n`)
  })
})

describe('a bug fix shows its failing test', () => {
  const assembled = assembleDeveloperDoctrine(extractShortVersion(roleFile), reference) ?? ''
  const rule = assembled.split('\n').find((line) => line.startsWith('**A bug fix shows its failing test.**')) ?? ''

  it('puts the rule in the injected block, for a Goal line that starts with Fix and for no other brief', () => {
    expect(rule).toContain('for one kind of brief only: its `**Goal:**` line starts with `Fix`')
    expect(rule).toContain('For any other brief it asks nothing.')
  })

  it('names the run without the fix and the run with it, at the cost of one filtered test', () => {
    expect(rule).toContain('fails without the fix and passes with it')
    expect(rule).toContain('Write the test first, run that one case with `-t`')
    expect(rule).toContain('then write the fix and run the case again')
    expect(rule).toContain('put their old content in place')
    expect(rule).toContain("Do not use git's stash")
    expect(rule).toContain('publish nothing while the old content is in place')
    expect(rule).toContain('one extra run of one filtered test, never of a suite')
    expect(rule).toContain('allowed in every flow')
  })

  it('names the place in the body and the one line for a fix without such a test', () => {
    expect(rule).toContain("under `## Decisions` in the pull request's body")
    expect(rule).toContain('the test file and case, the failing line without the fix as inline code')
    expect(rule).toContain('A fix that cannot have such a test says why there in one line.')
  })

  it("names the proof as the exception under Decisions in the reference's canonical form and table", () => {
    const fence = reference.indexOf('```markdown\n')
    expect(fence).toBeGreaterThanOrEqual(0)
    const start = reference.indexOf('\n## Decisions', fence)
    expect(start).toBeGreaterThanOrEqual(0)
    const form = reference.slice(start, reference.indexOf('## Test plan', start))
    expect(form.replace(/\s+/g, ' ')).toContain('The one exception is the proof of a bug fix')
    const row = reference.split('\n').find((line) => line.startsWith('| Decisions ')) ?? ''
    expect(row).toContain('with one exception: the proof that a bug fix')
  })
})
