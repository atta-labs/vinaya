import { describe, expect, it } from 'bun:test'
import { readIssueAgentAndModel } from './task-contract/dispatch-task'
import { parseRationaleDeps } from './task-contract/forge/parse-rationale-deps'
import {
  checkDispatchReadiness,
  conflictEdgeReader,
  siblingsSharingConflictEdge,
  type DispatchGateInput
} from './dispatch-gate'
import { edgesNameEachOther } from './task-contract/issue-validation'
import type { Task } from './task-contract/types'

describe('readIssueAgentAndModel', () => {
  it('returns none when the header names no agent', () => {
    expect(readIssueAgentAndModel('**Project:** demo')).toBeNull()
    expect(readIssueAgentAndModel('**Model:** custom-model')).toBeNull()
    expect(readIssueAgentAndModel('**Agent:** other')).toBeNull()
  })

  it('reads an agent without a model', () => {
    expect(readIssueAgentAndModel('**Agent:** claude\n**Project:** demo')).toEqual({ agent: 'claude' })
  })

  it('reads the declared model as written', () => {
    expect(readIssueAgentAndModel('**Agent:** codex\r\n**Model:**   Custom-Model  \r\n')).toEqual({
      agent: 'codex',
      model: 'Custom-Model'
    })
  })

  it('ignores commented-out declarations and section headings', () => {
    const comment = '<!--\n**Agent:** claude\n**Model:** sonnet\n## Objectives\n-->'
    expect(readIssueAgentAndModel(`${comment}\n**Model:** custom-model`)).toBeNull()
    expect(readIssueAgentAndModel(`${comment}\n**Agent:** codex\n**Model:** custom-model`)).toEqual({
      agent: 'codex',
      model: 'custom-model'
    })
  })

  it('reads the selection after a comment opener quoted in the title', () => {
    const body = 'Handle the literal `` `<!--` `` marker\n\n**Agent:** codex\n**Model:** custom-model'
    expect(readIssueAgentAndModel(body)).toEqual({ agent: 'codex', model: 'custom-model' })
  })

  it('ends a real comment at its closing marker even between backticks', () => {
    const body = '<!--\n**Agent:** claude\n`-->`\n\n**Agent:** codex\n**Model:** custom-model'
    expect(readIssueAgentAndModel(body)).toEqual({ agent: 'codex', model: 'custom-model' })
  })

  it.each(['**Agent:** claude\n**Agent:** codex', '**Agent:** codex\n**Model:** first-model\n**Model:** second-model'])(
    'returns none for duplicate declarations (%s)',
    (body) => {
      expect(readIssueAgentAndModel(body)).toBeNull()
    }
  )

  it('ignores inline mentions, fenced examples and fields under rationale headings', () => {
    const body = [
      'The title mentions **Agent:** claude',
      '```md',
      '**Agent:** claude',
      '```',
      "## Planner's rationale",
      '**Agent:** codex',
      '**Model:** custom-model'
    ].join('\n')
    expect(readIssueAgentAndModel(body)).toBeNull()
  })
})

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: '12',
    title: 'Some task',
    issue: 326,
    projects: ['app'],
    dependsOn: [],
    conflictsWith: [],
    rationaleMarkdown: '',
    ...overrides
  }
}

function makeInput(overrides: Partial<DispatchGateInput> = {}): DispatchGateInput {
  return {
    trancheSlug: 'sample-tranche-v1',
    task: makeTask(),
    issue: { number: 326, state: 'open' },
    issueRationalePass: true,
    dependsOn: [],
    conflictsWith: [],
    priorTask: null,
    priorTrancheArchival: [],
    principalAllowlist: ['daniboomerang'],
    ...overrides
  }
}

describe('checkDispatchReadiness', () => {
  it('is ready when every predicate holds', () => {
    const result = checkDispatchReadiness(makeInput())
    expect(result).toEqual({ ready: true, blockers: [], blockerDetails: [] })
  })

  it('pairs each blocker message with its DispatchBlockerClass in blockerDetails', () => {
    const result = checkDispatchReadiness(makeInput({ task: makeTask({ issue: null }), issue: null }))
    expect(result.blockerDetails).toHaveLength(1)
    // @ts-expect-error -- bun:test's matcher types are stricter than vitest's; the assertion is unchanged
    expect(result.blockerDetails[0]).toEqual({ class: 'issue-existence', message: result.blockers[0] })
  })

  it('blocks when the topology row has no Issue (#TBD)', () => {
    const result = checkDispatchReadiness(makeInput({ task: makeTask({ issue: null }), issue: null }))
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toContain('issue-existence')
    expect(result.blockers[0]).toContain('#TBD')
  })

  it('blocks when the Issue number is a phantom reference', () => {
    const result = checkDispatchReadiness(makeInput({ issue: null }))
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toContain('phantom reference')
  })

  it('blocks a failed read of the Issue as issue-read-failed, never as a phantom reference', () => {
    const stderr = 'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: i/o timeout\n'
    const result = checkDispatchReadiness(makeInput({ issue: null, issueReadFailed: stderr }))
    expect(result.ready).toBe(false)
    expect(result.blockerDetails.map((b) => b.class)).toEqual(['issue-read-failed'])
    const message = result.blockers[0] ?? ''
    expect(message).toContain('#326')
    expect(message).toContain('could not be read')
    expect(message).toContain('not a claim that the Issue is missing')
    expect(message).toContain(stderr)
    expect(message).not.toContain('phantom reference')
  })

  it('blocks when the Issue fails the rationale gate', () => {
    const result = checkDispatchReadiness(makeInput({ issueRationalePass: false }))
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toContain('rationale')
    expect(result.blockers[0]).toContain('#326')
  })

  it('does not double-report rationale when the Issue itself does not exist', () => {
    const result = checkDispatchReadiness(
      makeInput({ task: makeTask({ issue: null }), issue: null, issueRationalePass: false })
    )
    expect(result.blockers).toHaveLength(1)
  })

  it('blocks on an unmerged depends-on edge', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '5', issue: 266, merged: false }] }))
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toContain('depends-on')
    expect(result.blockers[0]).toContain('#266')
  })

  it('passes a merged depends-on edge', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '5', issue: 266, merged: true }] }))
    expect(result.ready).toBe(true)
  })

  /**
   * `resolved: false` (the edge never matched any tranche/task/Issue at
   * all) must report UNRESOLVABLE, quoting the edge text — never the "not
   * merged yet" claim, which is a fact about the forge this case never
   * observed. Still blocks (conservative default), just says why honestly.
   */
  it('blocks an unresolvable depends-on edge with a distinct message, quoting the edge', () => {
    const result = checkDispatchReadiness(
      makeInput({ dependsOn: [{ id: 'unknown-tranche 2', issue: null, merged: false, resolved: false }] })
    )
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toContain('depends-on')
    expect(result.blockers[0]).toContain('UNRESOLVABLE')
    expect(result.blockers[0]).toContain('"unknown-tranche 2"')
    expect(result.blockers[0]).not.toContain('not merged yet')
  })

  it('an unmerged-but-resolved edge still gets the original "not merged yet" message', () => {
    const result = checkDispatchReadiness(
      makeInput({ dependsOn: [{ id: '5', issue: 266, merged: false, resolved: true }] })
    )
    expect(result.blockers[0]).toContain('not merged yet')
    expect(result.blockers[0]).not.toContain('UNRESOLVABLE')
  })

  it('names a dependency with no Issue yet as a task not merged, never as a pull request', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '2', issue: null, merged: false }] }))
    expect(result.blockers[0]).toContain('a task that is not merged yet')
    expect(result.blockers[0]).not.toContain('PR')
  })

  it('keeps the pull request wording for a dependency that has an Issue', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '2', issue: 12, merged: false }] }))
    expect(result.blockers[0]).toContain('whose PR is not merged yet')
  })

  it('`resolved` absent (every caller before #196) behaves exactly as before', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '5', issue: 266, merged: false }] }))
    expect(result.blockers[0]).toContain('not merged yet')
    expect(result.blockers[0]).not.toContain('UNRESOLVABLE')
  })

  it('blocks on an open conflicts-with edge', () => {
    const result = checkDispatchReadiness(
      makeInput({ conflictsWith: [{ id: '15', issue: 329, openOrInFlight: true }] })
    )
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toContain('conflicts-with')
    expect(result.blockers[0]).toContain('#329')
  })

  it('passes a conflicts-with edge that is not open/in-flight (e.g. merged or no branch)', () => {
    const result = checkDispatchReadiness(
      makeInput({ conflictsWith: [{ id: '15', issue: 329, openOrInFlight: false }] })
    )
    expect(result.ready).toBe(true)
  })

  it('no longer blocks when prior task fails every archival predicate (row-adjacency gate removed)', () => {
    const result = checkDispatchReadiness(
      makeInput({
        priorTask: { id: '10', issue: 282, issueClosed: false, prMerged: false, hasProvenance: false }
      })
    )
    expect(result.ready).toBe(true)
    expect(result.blockers.some((b) => b.includes('prior-archival'))).toBe(false)
  })

  it('passes when the prior task is fully archived', () => {
    const result = checkDispatchReadiness(
      makeInput({
        priorTask: { id: '10', issue: 282, issueClosed: true, prMerged: true, hasProvenance: true }
      })
    )
    expect(result.ready).toBe(true)
  })

  it('passes trivially when there is no prior task (first task of a fresh tranche)', () => {
    const result = checkDispatchReadiness(makeInput({ priorTask: null }))
    expect(result.ready).toBe(true)
  })

  it('blocks when a named project has an unarchived prior tranche', () => {
    const result = checkDispatchReadiness(
      makeInput({
        priorTrancheArchival: [{ project: 'app', priorTrancheSlug: 'example-tranche-v1', archived: false }]
      })
    )
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toContain('prior-tranche-archival')
    expect(result.blockers[0]).toContain('example-tranche-v1')
  })

  it('passes when a named project has an archived prior tranche', () => {
    const result = checkDispatchReadiness(
      makeInput({
        priorTrancheArchival: [{ project: 'app', priorTrancheSlug: 'example-tranche-v1', archived: true }]
      })
    )
    expect(result.ready).toBe(true)
  })

  it('passes trivially when a named project has no prior tranche at all', () => {
    const result = checkDispatchReadiness(
      makeInput({
        priorTrancheArchival: [{ project: 'app', priorTrancheSlug: null, archived: false }]
      })
    )
    expect(result.ready).toBe(true)
  })

  // ---- hand-closed dependency recognition ----------------------------------

  it('passes a depends-on edge hand-closed by a recognized Principal (real incident shape: #890)', () => {
    const result = checkDispatchReadiness(
      makeInput({
        dependsOn: [
          {
            id: '1',
            issue: 890,
            merged: false,
            issueState: 'closed',
            stateReason: 'completed',
            closedByActor: 'daniboomerang'
          }
        ]
      })
    )
    expect(result.ready).toBe(true)
  })

  it('blocks a depends-on edge closed by a non-recognized actor', () => {
    const result = checkDispatchReadiness(
      makeInput({
        dependsOn: [
          {
            id: '1',
            issue: 890,
            merged: false,
            issueState: 'closed',
            stateReason: 'completed',
            closedByActor: 'some-rando'
          }
        ]
      })
    )
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toContain('depends-on')
  })

  it('blocks a depends-on edge closed NOT_PLANNED even by a recognized Principal (abandoned, not resolved)', () => {
    const result = checkDispatchReadiness(
      makeInput({
        dependsOn: [
          {
            id: '1',
            issue: 890,
            merged: false,
            issueState: 'closed',
            stateReason: 'not_planned',
            closedByActor: 'daniboomerang'
          }
        ]
      })
    )
    expect(result.ready).toBe(false)
  })

  it('blocks an open depends-on edge even with a recognized closedByActor set (issueState must be closed)', () => {
    const result = checkDispatchReadiness(
      makeInput({
        dependsOn: [
          {
            id: '1',
            issue: 890,
            merged: false,
            issueState: 'open',
            stateReason: null,
            closedByActor: 'daniboomerang'
          }
        ]
      })
    )
    expect(result.ready).toBe(false)
  })

  it('recognizes a hand-close only by an author on the list the caller passed', () => {
    const result = checkDispatchReadiness(
      makeInput({
        dependsOn: [
          {
            id: '1',
            issue: 890,
            merged: false,
            issueState: 'closed',
            stateReason: 'completed',
            closedByActor: 'adopter-principal'
          }
        ],
        principalAllowlist: ['adopter-principal']
      })
    )
    expect(result.ready).toBe(true)
  })

  it('does not recognize a hand-close by an author left off the passed list — no built-in Principal', () => {
    const result = checkDispatchReadiness(
      makeInput({
        dependsOn: [
          {
            id: '1',
            issue: 890,
            merged: false,
            issueState: 'closed',
            stateReason: 'completed',
            closedByActor: 'daniboomerang'
          }
        ],
        principalAllowlist: ['adopter-principal']
      })
    )
    expect(result.ready).toBe(false)
  })

  it('still blocks an unresolved edge with no hand-close facts (unchanged pre-task-21 behavior)', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '5', issue: 266, merged: false }] }))
    expect(result.ready).toBe(false)
  })

  it('accumulates multiple independent blockers in one call', () => {
    const result = checkDispatchReadiness(
      makeInput({
        dependsOn: [{ id: '5', issue: 266, merged: false }],
        conflictsWith: [{ id: '15', issue: 329, openOrInFlight: true }]
      })
    )
    expect(result.blockers).toHaveLength(2)
  })
})

/**
 * A self-dependency is unsatisfiable by construction, so it is never a real
 * gate state — it is proof of a parser defect. Reported as INTERNAL rather
 * than through the "not merged yet" branch, which reads as a legitimate
 * serialization: two Developer agents faced with exactly that message
 * concluded the gate was a false positive and committed with `--no-verify`.
 */
describe('checkDispatchReadiness — self-dependency guard', () => {
  it("reports INTERNAL when an edge carries this task's own bare id", () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '12', issue: null, merged: false }] }))
    expect(result.ready).toBe(false)
    expect(result.blockers).toHaveLength(1)
    expect(result.blockers[0]).toContain('INTERNAL:')
    expect(result.blockers[0]).toContain('parser bug')
    expect(result.blockers[0]).toContain('parseRationaleDeps')
  })

  it('never claims "not merged yet" for a self-dependency', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '12', issue: null, merged: false }] }))
    expect(result.blockers[0]).not.toContain('not merged yet')
  })

  it("reports INTERNAL when an edge resolves to this task's own Issue number", () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '#326', issue: 326, merged: false }] }))
    expect(result.blockers[0]).toContain('INTERNAL:')
    expect(result.blockers[0]).toContain('#326')
  })

  it('matches a `#`-prefixed bare id against the task id', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '#12', issue: null, merged: false }] }))
    expect(result.blockers[0]).toContain('INTERNAL:')
  })

  it('prefers INTERNAL over UNRESOLVABLE when a self-reference also failed to resolve', () => {
    const result = checkDispatchReadiness(
      makeInput({ dependsOn: [{ id: '12', issue: null, merged: false, resolved: false }] })
    )
    expect(result.blockers[0]).toContain('INTERNAL:')
    expect(result.blockers[0]).not.toContain('UNRESOLVABLE')
  })

  it('leaves an ordinary unmerged edge to a different task completely unchanged', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '5', issue: 266, merged: false }] }))
    expect(result.blockers[0]).toContain('not merged yet')
    expect(result.blockers[0]).not.toContain('INTERNAL:')
  })

  it('a merged self-edge is still INTERNAL — merge status is irrelevant to an impossible edge', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '12', issue: null, merged: true }] }))
    expect(result.ready).toBe(false)
    expect(result.blockers[0]).toContain('INTERNAL:')
  })

  it('tags the self-dependency blocker with the internal-self-dependency class, not depends-on-not-merged', () => {
    const result = checkDispatchReadiness(makeInput({ dependsOn: [{ id: '12', issue: null, merged: false }] }))
    expect(result.blockerDetails[0]?.class).toBe('internal-self-dependency')
  })
})

/**
 * End-to-end from a real rationale body through the real parser, then through
 * the gate. This is the test that proves the guard covers a body, rather than
 * covering a hand-built fact object that merely resembles one.
 *
 * The originally-reported body phrased a CROSS-tranche reference as
 * slug-then-number in separate inline-code spans, and the trailing bare span
 * resolved against the HOST tranche — on that tranche's own task `1`, a task
 * depending on itself. A real fix removed that cause: bare spans are no longer
 * read as edges, so this body now declares only `#NNN` and reaches the gate
 * clean.
 *
 * The guard itself is unchanged and still needed — a body CAN still declare a
 * self-edge inside its labeled span, which is the second case below.
 */
describe('self-dependency — end-to-end from a real rationale body', () => {
  const BODY = [
    '**Dependency rationale** — `Depends-on: #1034` — `engine-conditional-edges-v1` task `1`',
    ' — because the conditional-edge work lands the shared type this task consumes.',
    '',
    '**Traps to avoid** — none known.'
  ].join('')

  it('the parser no longer produces the self-referencing edge (Issue #347)', () => {
    expect(parseRationaleDeps(BODY).dependsOn).toEqual(['#1034'])
  })

  it('the gate raises no INTERNAL blocker for that body any more — the cause is gone', () => {
    const parsed = parseRationaleDeps(BODY)
    const result = checkDispatchReadiness(
      makeInput({
        trancheSlug: 'engine-parallel-steps-v1',
        task: makeTask({ id: '1', issue: 1037 }),
        issue: { number: 1037, state: 'open' },
        dependsOn: parsed.dependsOn.map((id) => ({ id, issue: null, merged: false }))
      })
    )
    expect(result.blockers.filter((b) => b.includes('INTERNAL:'))).toHaveLength(0)
  })

  it('a body that DECLARES a self-edge in its labeled span is still INTERNAL', () => {
    // The guard's end-to-end coverage, on the shape that can still reach it:
    // task 1 of this tranche naming itself inside the labeled span.
    const selfBody =
      '**Dependency rationale** — `Depends-on: 1` — the shared type lands there.\n\n**Traps to avoid** — none known.'
    const parsed = parseRationaleDeps(selfBody)
    expect(parsed.dependsOn).toEqual(['1'])
    const result = checkDispatchReadiness(
      makeInput({
        trancheSlug: 'engine-parallel-steps-v1',
        task: makeTask({ id: '1', issue: 1037 }),
        issue: { number: 1037, state: 'open' },
        dependsOn: parsed.dependsOn.map((id) => ({ id, issue: null, merged: false }))
      })
    )
    const internal = result.blockers.filter((b) => b.includes('INTERNAL:'))
    expect(internal).toHaveLength(1)
    expect(internal[0]).toContain('parseRationaleDeps')
    expect(internal[0]).toContain('task 1')
    expect(internal[0]).toContain('#1037')
  })

  it('the legitimate cross-tranche edge in the same body is untouched by the guard', () => {
    const parsed = parseRationaleDeps(BODY)
    const result = checkDispatchReadiness(
      makeInput({
        trancheSlug: 'engine-parallel-steps-v1',
        task: makeTask({ id: '1', issue: 1037 }),
        issue: { number: 1037, state: 'open' },
        dependsOn: parsed.dependsOn.map((id) => ({ id, issue: null, merged: false }))
      })
    )
    const notMerged = result.blockers.filter((b) => b.includes('not merged yet'))
    expect(notMerged).toHaveLength(1)
    expect(notMerged[0]).toContain('#1034')
  })
})

describe('conflicts-with edge read from either side', () => {
  const subject = { ref: '1264', conflictsWith: [] as string[] }
  const sibling = { ref: '1255', conflictsWith: ['#1264'] }

  it('finds a sibling that names the subject though the subject names nobody', () => {
    expect(siblingsSharingConflictEdge(subject, [sibling])).toEqual([sibling])
  })

  it('finds a sibling the subject names though the sibling names nobody', () => {
    const quiet = { ref: '1255', conflictsWith: [] as string[] }
    expect(siblingsSharingConflictEdge({ ref: '1264', conflictsWith: ['#1255'] }, [quiet])).toEqual([quiet])
  })

  it('ignores an unrelated sibling and the subject itself', () => {
    const other = { ref: '9', conflictsWith: ['#8'] }
    expect(siblingsSharingConflictEdge(subject, [other, { ...subject }])).toEqual([])
  })

  it('answers exactly as the write gate reader does', () => {
    const cases = [sibling, { ref: '1255', conflictsWith: [] }, { ref: '2', conflictsWith: ['some-slug #1264'] }]
    for (const c of cases) {
      expect(siblingsSharingConflictEdge(subject, [c]).length === 1).toBe(edgesNameEachOther(subject, c))
    }
  })

  it('reads edges with the write gate reader itself, the same function', () => {
    expect(conflictEdgeReader).toBe(edgesNameEachOther)
  })

  it('blocks while the sibling pull request is open and releases once it merges (facts hand-fed)', () => {
    const edge = { id: '#1255', issue: 1255 }
    const blocked = checkDispatchReadiness(makeInput({ conflictsWith: [{ ...edge, openOrInFlight: true }] }))
    expect(blocked.ready).toBe(false)
    expect(blocked.blockers.join('\n')).toContain('conflicts with #1255 (#1255), whose PR is open or in-flight')
    const merged = checkDispatchReadiness(makeInput({ conflictsWith: [{ ...edge, openOrInFlight: false }] }))
    expect(merged.ready).toBe(true)
  })
})
