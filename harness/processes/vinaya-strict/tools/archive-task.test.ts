import { describe, expect, it } from 'bun:test'
import { PROVENANCE_HEADING, PROVENANCE_HEADINGS, REGION_PREFIXES } from './legacy-markers'
import { buildProvenanceBlock, hasProvenance, isEligibleForProvenance, taskRefFromBranch } from './archive-task'
import { extractIssue } from '@harness/kernel/adapters/code-host/github/extract-issue'
import type { MergedPrFacts } from './archive-task'

function facts(overrides: Partial<MergedPrFacts> = {}): MergedPrFacts {
  return {
    number: 42,
    headRefName: 'task/sample-tranche-v1/5d',
    body: '',
    mergedAt: '2026-07-02T12:00:00Z',
    mergeSha: 'abc123def456',
    comments: [],
    ...overrides
  }
}

// Canonical PR-body form: metadata fields in the header block, before the
// first h2 heading — where both the brief-validation gate and this module's
// extraction read them (headerRegion parity).
const FULL_BODY = `
**Tier:** 3
Closes #309
Project: app, core
For: a high-capability model (coding-agent CLI, dispatched session)
Ticket: none

## Summary

Ships the thing.

## Scope

One paragraph of blast radius.
`

describe('taskRefFromBranch', () => {
  it('parses a well-formed task branch', () => {
    expect(taskRefFromBranch('task/sample-tranche-v1/5d')).toEqual({
      tranche: 'sample-tranche-v1',
      taskId: '5d'
    })
  })

  it('returns null for a plan branch', () => {
    expect(taskRefFromBranch('plan/example-tranche-v1')).toBeNull()
  })

  it('returns null for a fix branch', () => {
    expect(taskRefFromBranch('fix/animate-button-aschild')).toBeNull()
  })

  it('returns null for main', () => {
    expect(taskRefFromBranch('main')).toBeNull()
  })

  it('returns null for a malformed task branch (missing taskId)', () => {
    expect(taskRefFromBranch('task/sample-tranche-v1')).toBeNull()
  })

  it('returns null for a malformed task branch (extra segment)', () => {
    expect(taskRefFromBranch('task/sample-tranche-v1/5d/extra')).toBeNull()
  })

  // A backlog Issue's branch — `tranche: null`, the
  // Issue number as `taskId` — is eligible for provenance on this signal
  // alone, no `vinaya/tranche:*` label needed.
  it('parses a backlog-Issue branch as { tranche: null, taskId: <issue> }', () => {
    expect(taskRefFromBranch('task/issue-521')).toEqual({ tranche: null, taskId: '521' })
  })
})

// A real regression: a task PR can close a tranche-labeled Issue from a
// non-task branch. `extractIssue` is the bin shim's second eligibility signal
// (alongside `taskRefFromBranch`) — it must find the closing Issue number so
// the shim can check that Issue's own `vinaya/tranche:*` label.
describe('extractIssue', () => {
  it('finds Closes #N on a non-task-branch PR body (the #530 shape)', () => {
    const body = '<!-- VINAYA:CLOSES:START -->\nCloses #524\n<!-- VINAYA:CLOSES:END -->\n\n## Summary\n\nCleanup fix.'
    expect(extractIssue(body, REGION_PREFIXES)).toEqual({ issue: 524, extraIssues: [], outsideHeader: false })
  })

  it('returns null when no Closes #N is present', () => {
    expect(extractIssue('## Summary\n\nNo closing reference here.', REGION_PREFIXES)).toEqual({
      issue: null,
      extraIssues: [],
      outsideHeader: false
    })
  })

  it('an EMPTY VINAYA:CLOSES pair strands the Issue rather than falling back to a body-wide reference', () => {
    // Anchored IS canonical: when the pair is present it replaces the header
    // block entirely, with deliberately no fallback to body-wide search (that
    // fallback is the decoy problem the anchor exists to solve). So a pair the
    // author left empty yields `issue: null` — a loud DANGLING at archive time —
    // while the stray reference elsewhere in the body is still flagged, not lost.
    const body = [
      '<!-- VINAYA:CLOSES:START -->',
      '<!-- VINAYA:CLOSES:END -->',
      '',
      '## Summary',
      '',
      'Closes #524 — but written outside the pair, so it does not close.'
    ].join('\n')
    expect(extractIssue(body, REGION_PREFIXES)).toEqual({ issue: null, extraIssues: [524], outsideHeader: false })
  })

  it('an empty VINAYA:CLOSES pair with no reference anywhere is null with nothing flagged', () => {
    const body = '<!-- VINAYA:CLOSES:START -->\n\n<!-- VINAYA:CLOSES:END -->\n\n## Summary\n\nNothing here.'
    expect(extractIssue(body, REGION_PREFIXES)).toEqual({ issue: null, extraIssues: [], outsideHeader: false })
  })

  it('a populated VINAYA:CLOSES pair still flags body-wide extras beyond its own reference', () => {
    const body = [
      '<!-- VINAYA:CLOSES:START -->',
      'Closes #524',
      '<!-- VINAYA:CLOSES:END -->',
      '',
      '## Summary',
      '',
      'Also Closes #530 in passing.'
    ].join('\n')
    expect(extractIssue(body, REGION_PREFIXES)).toEqual({ issue: 524, extraIssues: [530], outsideHeader: false })
  })
})

// That same regression, the actual shipped decision (not just its inputs):
// a task-branch `ref` is sufficient on its own; a non-task branch needs the
// closed Issue's own labels to carry `vinaya/tranche:*`.
describe('isEligibleForProvenance', () => {
  const ref = { tranche: 'sample-tranche-v1', taskId: '5d' }

  it('is eligible when ref is a real task branch, regardless of labels', () => {
    expect(isEligibleForProvenance(ref, [])).toBe(true)
    expect(isEligibleForProvenance(ref, ['unrelated'])).toBe(true)
  })

  it('is eligible when ref is null but the Issue carries a vinaya/tranche:* label (the #524/#530 shape)', () => {
    expect(isEligibleForProvenance(null, ['vinaya/tranche:herald-hardening-v1'])).toBe(true)
  })

  it('is NOT eligible when ref is null and no label starts with vinaya/tranche:', () => {
    expect(isEligibleForProvenance(null, ['bug', 'vinaya/needs:principal-input'])).toBe(false)
  })

  it('is NOT eligible when ref is null and there are no labels at all', () => {
    expect(isEligibleForProvenance(null, [])).toBe(false)
  })
})

describe('hasProvenance', () => {
  it('is false for no comments', () => {
    expect(hasProvenance([])).toBe(false)
  })

  it('is false when no comment carries the heading', () => {
    expect(hasProvenance(['LGTM', 'ship it'])).toBe(false)
  })

  it('is true when the first comment carries the heading', () => {
    expect(hasProvenance([`${PROVENANCE_HEADING.current} — task 1 (tranche x)`, 'unrelated'])).toBe(true)
  })

  it('is true for a comment written under the retired heading', () => {
    expect(hasProvenance([`${PROVENANCE_HEADING.old} — task 1 (tranche x)`])).toBe(true)
  })

  it('writes only the current heading', () => {
    expect(PROVENANCE_HEADINGS[0]).toBe(PROVENANCE_HEADING.current)
  })

  it('is false for a comment that only quotes the heading inside a sentence', () => {
    expect(hasProvenance([`Ruling: the \`${PROVENANCE_HEADING.current}\` comment is now posted on another PR.`])).toBe(
      false
    )
  })

  it('is true when the heading starts a later line of a comment', () => {
    expect(hasProvenance([`<!-- marker -->\n${PROVENANCE_HEADING.current} — task 1 (tranche x)`])).toBe(true)
  })

  it('is true when a later comment carries the heading', () => {
    expect(hasProvenance(['unrelated', 'also unrelated', `${PROVENANCE_HEADING.current} — task 1 (tranche x)`])).toBe(
      true
    )
  })
})

describe('buildProvenanceBlock', () => {
  it('assembles the full happy path with the exact heading format', () => {
    const { block, issue, dangling } = buildProvenanceBlock(
      facts({ body: FULL_BODY, briefCommentUrl: 'https://github.com/acme/widget/issues/309#issuecomment-1' })
    )
    expect(block.split('\n')[0]).toBe(`${PROVENANCE_HEADING.current} — task 5d (tranche sample-tranche-v1)`)
    expect(issue).toBe(309)
    expect(dangling).toEqual([
      'no code-reviewer verdict comment found on this PR',
      'no security-review verdict comment found on this PR'
    ])
    expect(block).toContain('- Issue:        #309  (closed by merge)')
    expect(block).toContain('- Tier:         3')
    expect(block).toContain('- Brief:        https://github.com/acme/widget/issues/309#issuecomment-1')
    expect(block).toContain('- Project(s):   app, core')
    expect(block).toContain('- Model/agent:  a high-capability model (coding-agent CLI, dispatched session)')
    expect(block).toContain('- Ticket:       none')
    expect(block).toContain('- Merged:       abc123def456 at 2026-07-02T12:00:00Z')
  })

  it('flags a missing vinaya:brief:v1 comment resolution as DANGLING (plan-brief-v1 task 2, #427)', () => {
    const { block, dangling } = buildProvenanceBlock(facts({ body: FULL_BODY }))
    expect(block).toContain('- Brief:        DANGLING — no vinaya:brief:v1 comment resolved for this task')
    expect(dangling).toContain('no `vinaya:brief:v1` comment resolved for Issue #309 — Brief field is DANGLING')
  })

  it('flags a missing For: field as DANGLING, does not fabricate a value', () => {
    const body = FULL_BODY.replace('For: a high-capability model (coding-agent CLI, dispatched session)\n', '')
    const { block, dangling } = buildProvenanceBlock(facts({ body }))
    expect(block).toContain('- Model/agent:  DANGLING — no For field in PR body')
    expect(dangling).toContain('no `For:` field found in PR body — Model/agent field is DANGLING')
  })

  it('flags a missing Closes #N as issue: null + DANGLING', () => {
    const body = FULL_BODY.replace('Closes #309', '')
    const { issue, block, dangling } = buildProvenanceBlock(facts({ body }))
    expect(issue).toBeNull()
    expect(block).toContain('- Issue:        DANGLING — no Closes #N in PR body')
    expect(dangling).toContain('no `Closes #N` found in PR body — Issue field is DANGLING, no Issue will be closed')
  })

  it('closes only the first of multiple distinct Closes # references, flags the rest', () => {
    const body = `${FULL_BODY}\n\nAlso relates to and Closes #400 as a side effect.`
    const { issue, dangling } = buildProvenanceBlock(facts({ body }))
    expect(issue).toBe(309)
    expect(dangling).toContain(
      'PR body references additional Issues (#400) beyond the first — closing only #309, the rest are flagged, not closed'
    )
  })

  it('does not double-count a repeated identical Closes # reference', () => {
    const body = `${FULL_BODY}\n\nCloses #309 (again, same issue).`
    const { issue, dangling } = buildProvenanceBlock(facts({ body }))
    expect(issue).toBe(309)
    expect(dangling.some((d) => d.includes('additional Issues'))).toBe(false)
  })

  it('ignores a Closes # reference inside a code fence or inline code (#311 regression)', () => {
    const body = `${FULL_BODY}\n\n## Test plan evidence\n\n\`\`\`\nBRANCH=plan/x PR_BODY="... Closes #123 ..." bun verify-brief.ts\n\`\`\`\n\nAnd inline: \`Closes #456\` as an example.`
    const { issue, dangling } = buildProvenanceBlock(facts({ body }))
    expect(issue).toBe(309)
    expect(dangling.some((d) => d.includes('additional Issues'))).toBe(false)
  })

  it('still resolves a Closes #N placed outside the header block, with a flag (defensive fallback)', () => {
    const body = '**Tier:** 3\nProject: app\nFor: Sonnet\n\n## Summary\n\nShips it. Closes #309'
    const { issue, dangling } = buildProvenanceBlock(facts({ body }))
    expect(issue).toBe(309)
    expect(dangling.some((d) => d.includes('outside the PR body'))).toBe(true)
  })

  it('does not extract a field value from prose that merely mentions the field name (#311 regression)', () => {
    const body = `${FULL_BODY.replace('Ticket: none\n', '')}\n\n## Decisions made\n\n- **\`Ticket:\` field.** Extracted via the same tolerant field-pattern as Project/For; absent means none.`
    const { block } = buildProvenanceBlock(facts({ body }))
    expect(block).toContain('- Ticket:       none')
    expect(block).not.toContain('Extracted via')
  })

  it('flags a Project field that only appears after a heading as DANGLING (#311 regression)', () => {
    const body = `${FULL_BODY.replace('Project: app, core\n', '')}\n\n## Notes\n\nThe Project: app field lives here, wrongly.`
    const { block, dangling } = buildProvenanceBlock(facts({ body }))
    expect(block).toContain('- Project(s):   DANGLING — no Project field in PR body')
    expect(dangling).toContain('no `Project:` field found in PR body — Project(s) field is DANGLING')
  })

  it('flags a missing Tier field as DANGLING', () => {
    const body = FULL_BODY.replace('**Tier:** 3', '')
    const { block, dangling } = buildProvenanceBlock(facts({ body }))
    expect(block).toContain('- Tier:         DANGLING — no Tier field in PR body')
    expect(dangling).toContain('no `Tier:` field found in PR body — Tier field is DANGLING')
  })

  it('captures a code-review APPROVE verdict comment when present', () => {
    const comments = ['VERDICT: APPROVE\n\nBRIEF CONFORMANCE: clean. Looks good.']
    const { block, dangling } = buildProvenanceBlock(facts({ body: FULL_BODY, comments }))
    expect(block).toContain('- Code review:  APPROVE')
    expect(dangling.some((d) => d.includes('code-reviewer'))).toBe(false)
  })

  it('flags a missing code-review verdict comment as DANGLING', () => {
    const { block, dangling } = buildProvenanceBlock(facts({ body: FULL_BODY }))
    expect(block).toContain('- Code review:  no code-reviewer pass was run before merge — DANGLING, see below')
    expect(dangling).toContain('no code-reviewer verdict comment found on this PR')
  })

  it('captures a security PASS verdict comment when present', () => {
    const comments = ['VERDICT: PASS\n\nFINDINGS: none.']
    const { block, dangling } = buildProvenanceBlock(facts({ body: FULL_BODY, comments }))
    expect(block).toContain('- Security:     PASS')
    expect(dangling.some((d) => d.includes('security-review'))).toBe(false)
  })

  it('flags a missing security verdict comment as DANGLING', () => {
    const { block, dangling } = buildProvenanceBlock(facts({ body: FULL_BODY }))
    expect(block).toContain('- Security:     no security-review pass was run before merge — DANGLING, see below')
    expect(dangling).toContain('no security-review verdict comment found on this PR')
  })

  it('labels the task from the branch when headRefName does not match task/<tranche>/<n>', () => {
    const { block } = buildProvenanceBlock(facts({ body: FULL_BODY, headRefName: 'fix/some-branch' }))
    expect(block.split('\n')[0]).toBe(`${PROVENANCE_HEADING.current} — task (branch fix/some-branch)`)
  })

  // A backlog Issue's `task/issue-<n>` branch labels
  // as its own Issue, not a tranche/task-id pair.
  it('labels a backlog-Issue branch as its own Issue, not a tranche/task-id pair', () => {
    const { block } = buildProvenanceBlock(
      facts({ body: FULL_BODY.replace('Closes #309', 'Closes #521'), headRefName: 'task/issue-521' })
    )
    expect(block.split('\n')[0]).toBe(`${PROVENANCE_HEADING.current} — task (backlog Issue #521)`)
  })

  it('flags a missing Project field as DANGLING', () => {
    const body = FULL_BODY.replace('Project: app, core\n', '')
    const { block, dangling } = buildProvenanceBlock(facts({ body }))
    expect(block).toContain('- Project(s):   DANGLING — no Project field in PR body')
    expect(dangling).toContain('no `Project:` field found in PR body — Project(s) field is DANGLING')
  })

  it('a PRESENT-but-empty field is DANGLING, not an empty value — assemble, never author', () => {
    // The `·` separator terminates the field's value pattern, so a field whose
    // value is nothing but the separator reads as present-with-no-value. The
    // cardinal constraint says the block must not fabricate or default: it
    // DANGLES, exactly as an absent field does.
    const body = FULL_BODY.replace('Project: app, core', 'Project: ·')
    const { block, dangling } = buildProvenanceBlock(facts({ body }))
    expect(block).toContain('- Project(s):   DANGLING — no Project field in PR body')
    expect(dangling).toContain('no `Project:` field found in PR body — Project(s) field is DANGLING')
  })

  it('an empty Ticket field falls back to the literal "none", the one sanctioned default', () => {
    // `Ticket:` is the single field with a defaulted value — it is optional by
    // design, so its absence is not a provenance hole and must not DANGLE.
    const body = FULL_BODY.replace('Ticket: none\n', '')
    const { block, dangling } = buildProvenanceBlock(facts({ body }))
    expect(block).toContain('- Ticket:       none')
    expect(dangling.some((d) => d.includes('Ticket'))).toBe(false)
  })

  it('copies the merge SHA and timestamp verbatim from the frozen facts', () => {
    const { block } = buildProvenanceBlock(
      facts({ body: FULL_BODY, mergeSha: 'deadbeef0001', mergedAt: '2026-08-18T09:30:00Z' })
    )
    expect(block).toContain('- Merged:       deadbeef0001 at 2026-08-18T09:30:00Z')
  })

  it('appends every DANGLING reason in one trailing line, not one per field', () => {
    // A body with nothing the Archivist can copy: the block still renders in
    // full, every field marked, and the reasons collected once at the end.
    const { block, dangling } = buildProvenanceBlock(facts({ body: '## Summary\n\nNothing to copy.' }))
    const trailing = block.split('\n').filter((l) => l.startsWith('DANGLING: '))
    expect(trailing).toHaveLength(1)
    expect(dangling.length).toBeGreaterThan(1)
    for (const reason of dangling) expect(trailing[0]).toContain(reason)
  })
})

describe('a merged body that opens with a summary', () => {
  const report = FULL_BODY.replace('## Summary\n\nShips the thing.\n\n', '')
  const opened = `Project: decoy. For: nobody, \`Closes #999\`.\n\n# Details for the agents\n${report}`
  const read = (body: string) => buildProvenanceBlock(facts({ body }))

  it('gives the Issue, Project and model the earlier layout gives, and reads none from the summary', () => {
    const { block, issue } = read(opened)
    expect(issue).toBe(309)
    expect(block).toBe(read(report).block)
    expect(block).toContain('- Project(s):   app, core')
    expect(block).not.toContain('decoy')
    expect(block).not.toContain('999')
  })

  it('leaves a field found only in the summary missing', () => {
    const body = opened.replace('Project: app, core\n', '').replace('Project: decoy.', 'Project: decoy')
    expect(read(body).block).toContain('- Project(s):   DANGLING — no Project field in PR body')
  })

  it('flags a second real closing reference and closes only the first', () => {
    const { issue, dangling } = read(`${opened}\nCloses #400\n`)
    expect(issue).toBe(309)
    expect(dangling.some((d) => d.includes('additional Issues') && d.includes('#400'))).toBe(true)
  })
})
