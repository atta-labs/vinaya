import { describe, expect, it } from 'bun:test'
import type { GhIssue } from '@harness/kernel/adapters/code-host/github/gh'
import {
  buildIssueEntries,
  buildTaskEntries,
  checkA1,
  checkA2,
  checkA3,
  checkClosesNTopology,
  checkD1,
  checkL1,
  checkL2,
  checkL3,
  checkL4,
  checkL5,
  checkR1,
  checkR2,
  checkR3,
  checkT1,
  checkT2,
  checkT3,
  type CheckResult,
  extractClosesReferences,
  type ForgeIssue,
  type TrancheFile,
  scopeT2ToPlanPr,
  type TaskEntry
} from './coherence-checks'
import type { ForgeFacts, Task } from '../tools/task-contract/types'
import { buildCollisionPeers } from '../tools/task-contract/forge/forge-write'
import { checkFileCollisions, DEFAULT_COLLISION_THRESHOLD } from '../tools/task-contract/issue-validation'

// ---------- fixture helpers ---------------------------------------------------

function makeTask(id: string, issue: number | null = null, dependsOn: string[] = []): Task {
  return { id, title: `Task ${id}`, issue, projects: ['sample'], dependsOn, conflictsWith: [], rationaleMarkdown: '' }
}

function makeFacts(overrides: Partial<ForgeFacts> = {}): ForgeFacts {
  return {
    issueState: 'open',
    assigned: false,
    blockedLabel: false,
    branchExists: false,
    prState: 'none',
    reviewDecision: 'none',
    stateReason: null,
    closedAt: null,
    mergedAt: null,
    closedByActor: null,
    ...overrides
  }
}

function makeEntry(
  trancheSlug: string,
  taskId: string,
  issue: number | null,
  facts: ForgeFacts | undefined,
  archived = false,
  dependsOn: string[] = []
): TaskEntry {
  return {
    trancheSlug,
    archived,
    task: makeTask(taskId, issue, dependsOn),
    facts
  }
}

function makeTrancheFile(slug: string, archived: boolean, taskCount = 2): TrancheFile {
  return {
    slug,
    archived,
    tranche: {
      name: slug,
      lifecycle: archived ? 'complete' : 'active',
      goal: 'test',
      tasks: Array.from({ length: taskCount }, (_, i) => makeTask(String(i + 1), 100 + i + 1)),
      backlog: []
    }
  }
}

function passesWithNoFailures(r: CheckResult) {
  expect(r.status).toBe('pass')
  expect(r.failures).toHaveLength(0)
}

// ---------- closes-N: Closes #N gate (Layer 1) -------------------------

describe('checkClosesNTopology', () => {
  it('ok — non-task branch bypasses entirely', () => {
    const r = checkClosesNTopology('fix/something', '', [])
    expect(r).toEqual({ ok: true })
  })

  it('ok — task branch with matching Closes #N in body', () => {
    const files = [makeTrancheFile('sample-tranche', false)]
    files[0]!.tranche.tasks = [makeTask('2', 264)]
    const r = checkClosesNTopology('task/sample-tranche/2', 'Summary\n\nCloses #264\n', files)
    expect(r.ok).toBe(true)
    expect(r.expectedIssue).toBe(264)
  })

  it('fail — the branch tranche could not be read from the forge', () => {
    const r = checkClosesNTopology('task/unknown-iter/2', 'Closes #1', [])
    expect(r.ok).toBe(false)
    expect(r.message).toContain('the tranche could not be read from the forge')
    expect(r.message).toContain('no Issue carries the tranche label "unknown-iter"')
    expect(r.message).toContain('the forge was unreachable')
    expect(r.message).not.toMatch(/topology file|\.md\b/)
  })

  // A backlog Issue's task/issue-<n> branch — no
  // tranche, no topology file, ever — resolves entirely off the branch's
  // own issue number, never falling into the "no topology file found"
  // failure a tranche-shaped branch with an unresolvable slug would hit.
  it('ok — backlog Issue branch (task/issue-<n>) with matching Closes #N, no topology file needed at all', () => {
    const r = checkClosesNTopology('task/issue-541', 'Summary\n\nCloses #541\n', [])
    expect(r).toEqual({ ok: true, expectedIssue: 541 })
  })

  it('fail — backlog Issue branch (task/issue-<n>) whose PR body is missing its own Closes #N', () => {
    const r = checkClosesNTopology('task/issue-541', 'Summary\n\nCloses #999\n', [])
    expect(r.ok).toBe(false)
    expect(r.expectedIssue).toBe(541)
    expect(r.message).toMatch(/does not contain `Closes #541`/)
  })

  it('fail — task id not found in topology', () => {
    const files = [makeTrancheFile('sample-tranche', false)]
    files[0]!.tranche.tasks = [makeTask('1', 263)]
    const r = checkClosesNTopology('task/sample-tranche/99', 'Closes #1', files)
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/not found in sample-tranche topology/)
  })

  it('fail — task has no Issue number (#TBD)', () => {
    const files = [makeTrancheFile('sample-tranche', false)]
    files[0]!.tranche.tasks = [makeTask('2', null)]
    const r = checkClosesNTopology('task/sample-tranche/2', 'Closes #1', files)
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/has no Issue number/)
  })

  it('fail — PR body does not reference the expected issue', () => {
    const files = [makeTrancheFile('sample-tranche', false)]
    files[0]!.tranche.tasks = [makeTask('2', 264)]
    const r = checkClosesNTopology('task/sample-tranche/2', 'Summary\n\nCloses #999\n', files)
    expect(r.ok).toBe(false)
    expect(r.expectedIssue).toBe(264)
    expect(r.message).toMatch(/does not contain `Closes #264`/)
  })

  it('ok — accepts fixes/resolves synonyms and is case-insensitive', () => {
    const files = [makeTrancheFile('sample-tranche', false)]
    files[0]!.tranche.tasks = [makeTask('2', 264)]
    for (const phrase of ['Fixes #264', 'RESOLVES #264', 'fix: #264', 'close #264']) {
      const r = checkClosesNTopology('task/sample-tranche/2', phrase, files)
      expect(r.ok).toBe(true)
    }
  })

  it('ok — branch with a suffixed task id (e.g. 7a)', () => {
    const files = [makeTrancheFile('sample-tranche', false)]
    files[0]!.tranche.tasks = [makeTask('7a', 300)]
    const r = checkClosesNTopology('task/sample-tranche/7a', 'Closes #300', files)
    expect(r.ok).toBe(true)
    expect(r.expectedIssue).toBe(300)
  })

  // ---------- reverse direction: task-closing PR on a mismatched branch ------
  // (a real feature-branch + Issue live gap this closes)

  it('fail — non-task branch closes a real task Issue (reverse gate)', () => {
    const taskIssueRefs = new Map([[509, { trancheSlug: 'vinaya-pages-v1', taskId: '2' }]])
    const r = checkClosesNTopology('feat/vinaya-landing-v3', 'Closes #509', [], taskIssueRefs)
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/^closes-n-reverse:/)
    expect(r.message).toContain('branch "feat/vinaya-landing-v3"')
    expect(r.message).toContain('closes #509')
    expect(r.message).toContain('task 2 of tranche "vinaya-pages-v1"')
    expect(r.message).toContain('not named "task/vinaya-pages-v1/2"')
  })

  it('ok — non-task branch closes an ordinary (non-task) Issue', () => {
    const taskIssueRefs = new Map([[42, null]])
    const r = checkClosesNTopology('fix/some-typo', 'Closes #42', [], taskIssueRefs)
    expect(r).toEqual({ ok: true })
  })

  it('ok — non-task branch closes an Issue absent from the resolved map (unresolved forge lookup)', () => {
    const r = checkClosesNTopology('fix/some-typo', 'Closes #42', [], new Map())
    expect(r).toEqual({ ok: true })
  })

  it('ok — task branch correctly named for the task Issue it closes (reverse passes trivially)', () => {
    const files = [makeTrancheFile('sample-tranche', false)]
    files[0]!.tranche.tasks = [makeTask('2', 264)]
    const taskIssueRefs = new Map([[264, { trancheSlug: 'sample-tranche', taskId: '2' }]])
    const r = checkClosesNTopology('task/sample-tranche/2', 'Closes #264', files, taskIssueRefs)
    expect(r.ok).toBe(true)
    expect(r.expectedIssue).toBe(264)
  })

  it('fail — task branch closes a DIFFERENT task Issue than its own name implies', () => {
    const files = [makeTrancheFile('sample-tranche', false)]
    files[0]!.tranche.tasks = [makeTask('2', 264), makeTask('3', 265)]
    const taskIssueRefs = new Map([[265, { trancheSlug: 'sample-tranche', taskId: '3' }]])
    const r = checkClosesNTopology('task/sample-tranche/2', 'Closes #265', files, taskIssueRefs)
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/^closes-n-reverse:/)
    expect(r.message).toContain('not named "task/sample-tranche/3"')
  })
})

// ---------- A1: closed-without-merge -----------------------------------------

/** The Principal list every A1 case passes, unless a case is about the list itself. */
const PRINCIPALS = ['daniboomerang']

describe('A1: closed-without-merge', () => {
  it('pass — closed issue with merged PR', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed', prState: 'merged' }))]
    passesWithNoFailures(checkA1(entries, PRINCIPALS))
  })

  it('fail — closed issue with no PR (prState: none)', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed', prState: 'none' }))]
    const r = checkA1(entries, PRINCIPALS)
    expect(r.status).toBe('fail')
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]!.issue).toBe(101)
    expect(r.failures[0]!.tranche).toBe('iter-1')
    expect(r.failures[0]!.reason).toMatch(/prState: none/)
  })

  it('fail — closed issue with open PR (unusual but checkable)', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed', prState: 'open' }))]
    expect(checkA1(entries, PRINCIPALS).status).toBe('fail')
  })

  it('skip — open issue is not an A1 concern', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'open', prState: 'none' }))]
    passesWithNoFailures(checkA1(entries, PRINCIPALS))
  })

  it('skip — entry with no facts (forge unavailable)', () => {
    const entries = [makeEntry('iter-1', '1', 101, undefined)]
    passesWithNoFailures(checkA1(entries, PRINCIPALS))
  })

  it('info — closed-without-merge before COHERENCE_ENFORCED_FROM is grandfathered', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({ issueState: 'closed', prState: 'none', closedAt: '2026-06-30T23:59:59Z' })
      )
    ]
    const r = checkA1(entries, PRINCIPALS)
    expect(r.status).toBe('info')
    expect(r.failures[0]!.grandfathered).toBe(true)
  })

  it('fail — closed-without-merge on/after COHERENCE_ENFORCED_FROM is not grandfathered', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({ issueState: 'closed', prState: 'none', closedAt: '2026-07-01T00:00:00Z' })
      )
    ]
    const r = checkA1(entries, PRINCIPALS)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.grandfathered).toBe(false)
  })

  it('pass — closed NOT_PLANNED with no merged PR is a dropped task, not a failure', () => {
    const entries = [
      makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed', prState: 'none', stateReason: 'not_planned' }))
    ]
    passesWithNoFailures(checkA1(entries, PRINCIPALS))
  })

  it('fail — closed COMPLETED with no merged PR still fails (done-but-unprovable)', () => {
    const entries = [
      makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed', prState: 'none', stateReason: 'completed' }))
    ]
    const r = checkA1(entries, PRINCIPALS)
    expect(r.status).toBe('fail')
    expect(r.failures).toHaveLength(1)
  })

  // ---- hand-closed dependency recognition ----------------------------------

  it('pass — closed COMPLETED, no merged PR, but hand-closed by a recognized Principal', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({
          issueState: 'closed',
          prState: 'none',
          stateReason: 'completed',
          closedByActor: 'daniboomerang'
        })
      )
    ]
    passesWithNoFailures(checkA1(entries, ['daniboomerang']))
  })

  it('fail — closed COMPLETED, no merged PR, closed by a non-recognized actor', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({ issueState: 'closed', prState: 'none', stateReason: 'completed', closedByActor: 'some-rando' })
      )
    ]
    const r = checkA1(entries, ['daniboomerang'])
    expect(r.status).toBe('fail')
    expect(r.failures).toHaveLength(1)
  })

  it('fail — closed NOT_PLANNED is a dropped task, not "hand-closed done" — even by a recognized Principal', () => {
    // stateReason: 'not_planned' short-circuits to pass at the top of the loop
    // (a dropped task, not an A1 concern at all) — asserting the reason here
    // guards against ever moving the hand-close check ahead of that
    // short-circuit and treating NOT_PLANNED as a resolution.
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({
          issueState: 'closed',
          prState: 'none',
          stateReason: 'not_planned',
          closedByActor: 'daniboomerang'
        })
      )
    ]
    passesWithNoFailures(checkA1(entries, ['daniboomerang']))
  })

  it('pass — merged PR still wins on its own, independent of closedByActor', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({ issueState: 'closed', prState: 'merged', stateReason: 'completed', closedByActor: null })
      )
    ]
    passesWithNoFailures(checkA1(entries, ['daniboomerang']))
  })

  it('fail — a hand-close by an author left off the passed list: there is no built-in Principal to fall back on', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({
          issueState: 'closed',
          prState: 'none',
          stateReason: 'completed',
          closedByActor: 'daniboomerang'
        })
      )
    ]
    const r = checkA1(entries, ['someone-else'])
    expect(r.status).toBe('fail')
    expect(r.failures).toHaveLength(1)
  })
})

// ---------- entry builders ----------------------------------------------------

describe('buildIssueEntries / buildTaskEntries', () => {
  const dropped = makeFacts({ issueState: 'closed', prState: 'merged', stateReason: 'not_planned' })
  const standing = makeFacts({ issueState: 'closed', prState: 'merged', stateReason: 'completed' })
  const tasks = [makeTask('3', 101), makeTask('3', 102), makeTask('4', null)]
  const facts = new Map([
    [101, dropped],
    [102, standing]
  ])

  it('buildIssueEntries keeps one entry per Issue, each with its own facts', () => {
    const entries = buildIssueEntries('t', false, tasks, facts)
    expect(entries.map((e) => [e.task.issue, e.facts])).toEqual([
      [101, dropped],
      [102, standing],
      [null, undefined]
    ])
  })

  it('buildTaskEntries yields one entry per task number carrying the standing Issue’s facts', () => {
    const entries = buildTaskEntries('t', false, tasks, facts)
    expect(entries.map((e) => [e.task.id, e.task.issue, e.facts])).toEqual([
      ['3', 102, standing],
      ['4', null, undefined]
    ])
  })

  it('buildTaskEntries lets an open Issue stand over a newer closed one', () => {
    const open = makeFacts({ issueState: 'open' })
    const entries = buildTaskEntries(
      't',
      false,
      tasks.slice(0, 2),
      new Map([
        [101, open],
        [102, dropped]
      ])
    )
    expect(entries.map((e) => e.task.issue)).toEqual([101])
  })

  it('leaves facts undefined when the forge was unavailable', () => {
    expect(buildTaskEntries('t', false, tasks, undefined).every((e) => e.facts === undefined)).toBe(true)
  })
})

// ---------- A2: archived-without-provenance ----------------------------------

describe('A2: archived-without-provenance', () => {
  it('pass — closed+merged entry with provenance present', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed', prState: 'merged' }))]
    const map = new Map([['101', true]])
    passesWithNoFailures(checkA2(entries, map))
  })

  it('fail — closed+merged entry with no provenance', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed', prState: 'merged' }))]
    const map = new Map([['101', false]])
    const r = checkA2(entries, map)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.task).toBe('1')
    expect(r.failures[0]!.reason).toMatch(/Vinaya provenance/)
  })

  it('skip — open issue is not checked for provenance', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'open', prState: 'open' }))]
    const map = new Map<string, boolean>()
    passesWithNoFailures(checkA2(entries, map))
  })

  it('skip — entry absent from map (forge error fetching provenance)', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed', prState: 'merged' }))]
    // key absent → skip
    const map = new Map<string, boolean>()
    passesWithNoFailures(checkA2(entries, map))
  })

  it('skip — entry with no facts at all (forge unavailable) is never flagged', () => {
    // A forge outage leaves `facts` undefined. A2 must not read the provenance
    // map for such an entry: a missing provenance comment is unknowable, not absent.
    // The map is seeded `false` — the value that WOULD produce a finding — on
    // purpose. `!e.facts` fires first so the entry never reaches the lookup,
    // which is exactly the point: not "no map entry, so nothing to report", but
    // "a would-fail map entry, still nothing to report, because facts are unknown".
    const entries = [makeEntry('iter-1', '1', 101, undefined)]
    const map = new Map([['101', false]])
    passesWithNoFailures(checkA2(entries, map))
  })

  it('info — missing provenance before COHERENCE_ENFORCED_FROM is grandfathered', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({ issueState: 'closed', prState: 'merged', mergedAt: '2026-06-15T10:00:00Z' })
      )
    ]
    const map = new Map([['101', false]])
    const r = checkA2(entries, map)
    expect(r.status).toBe('info')
    expect(r.failures[0]!.grandfathered).toBe(true)
  })

  it('skip — an Issue closed as not planned is never owed a close-out', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({
          issueState: 'closed',
          prState: 'merged',
          stateReason: 'not_planned',
          mergedAt: '2026-08-01T00:00:00Z'
        })
      )
    ]
    passesWithNoFailures(checkA2(entries, new Map([['101', false]])))
  })

  it('keys the lookup by Issue number: two Issues sharing a task number are judged apart', () => {
    const merged = makeFacts({ issueState: 'closed', prState: 'merged', mergedAt: '2026-08-01T00:00:00Z' })
    const entries = [makeEntry('iter-1', '3', 101, merged), makeEntry('iter-1', '3', 102, merged)]
    const r = checkA2(
      entries,
      new Map([
        ['101', true],
        ['102', false]
      ])
    )
    expect(r.status).toBe('fail')
    expect(r.failures.map((f) => f.issue)).toEqual([102])
  })

  it('skip — a lookup keyed by slug and task id is not an answer for any Issue', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed', prState: 'merged' }))]
    passesWithNoFailures(checkA2(entries, new Map([['iter-1/1', false]])))
  })

  it('fail — missing provenance on/after COHERENCE_ENFORCED_FROM is not grandfathered', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({ issueState: 'closed', prState: 'merged', mergedAt: '2026-07-05T10:00:00Z' })
      )
    ]
    const map = new Map([['101', false]])
    const r = checkA2(entries, map)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.grandfathered).toBe(false)
  })
})

describe('A2: fresh merge', () => {
  const NOW = Date.parse('2026-08-01T12:00:00Z')
  const MINUTE = 60_000
  const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
  const unclosed = (issue: number, mergedAt: string | null) =>
    makeEntry('iter-1', String(issue), issue, makeFacts({ issueState: 'closed', prState: 'merged', mergedAt }))
  const run = (...entries: TaskEntry[]) =>
    checkA2(entries, new Map(entries.map((e) => [String(e.task.issue), false])), NOW)

  it('does not fail for a fresh merge, also one whose time reads slightly in the future', () => {
    for (const msAgo of [15_000, 29 * MINUTE, -10 * MINUTE]) {
      const r = run(unclosed(101, at(msAgo)))
      expect(r.status).toBe('pass')
      expect(r.failures).toEqual([])
      expect(r.pendingCloseOuts).toEqual([
        { issue: 101, tranche: 'iter-1', task: '101', requiredFrom: at(msAgo - 30 * MINUTE) }
      ])
    }
  })

  it('fails a merge that is not a fresh merge: 30 minutes old, no time, or too far ahead', () => {
    for (const mergedAt of [at(30 * MINUTE), null, at(-31 * MINUTE)]) {
      const r = run(unclosed(101, mergedAt))
      expect(r.status).toBe('fail')
      expect(r.pendingCloseOuts).toBeUndefined()
    }
  })

  it('a fresh merge hides nothing: an older one without a comment fails and is named', () => {
    const r = run(unclosed(101, at(MINUTE)), unclosed(102, at(120 * MINUTE)))
    expect(r.status).toBe('fail')
    expect(r.failures.map((f) => f.issue)).toEqual([102])
    expect(r.pendingCloseOuts?.map((p) => p.issue)).toEqual([101])
  })
})

// ---------- A3: auto-close-misfire -------------------------------------------

describe('A3: auto-close-misfire (headline check)', () => {
  it('pass — merged PR + closed issue', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ prState: 'merged', issueState: 'closed' }))]
    passesWithNoFailures(checkA3(entries))
  })

  it('fail — merged PR but issue still open', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ prState: 'merged', issueState: 'open' }))]
    const r = checkA3(entries)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.issue).toBe(101)
    expect(r.failures[0]!.reason).toMatch(/misfire/)
  })

  it('pass — open PR does not trigger A3', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ prState: 'open', issueState: 'open' }))]
    passesWithNoFailures(checkA3(entries))
  })

  it('skip — no facts', () => {
    passesWithNoFailures(checkA3([makeEntry('iter-1', '1', 101, undefined)]))
  })

  it('info — misfire before COHERENCE_ENFORCED_FROM is grandfathered', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({ prState: 'merged', issueState: 'open', mergedAt: '2026-06-01T00:00:00Z' })
      )
    ]
    const r = checkA3(entries)
    expect(r.status).toBe('info')
    expect(r.failures[0]!.grandfathered).toBe(true)
  })

  it('fail — misfire on/after COHERENCE_ENFORCED_FROM is not grandfathered', () => {
    const entries = [
      makeEntry(
        'iter-1',
        '1',
        101,
        makeFacts({ prState: 'merged', issueState: 'open', mergedAt: '2026-07-02T00:00:00Z' })
      )
    ]
    const r = checkA3(entries)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.grandfathered).toBe(false)
  })
})

// ---------- T1: phantom-issue-ref --------------------------------------------

describe('T1: phantom-issue-ref', () => {
  it('pass — task with issue number has facts', () => {
    const entries = [makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'open' }))]
    passesWithNoFailures(checkT1(entries))
  })

  it('fail — task has issue number but no facts (issue does not exist)', () => {
    const entries = [makeEntry('iter-1', '1', 999, undefined)]
    const r = checkT1(entries)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.issue).toBe(999)
    expect(r.failures[0]!.reason).toMatch(/does not resolve/)
  })

  it('skip — task with null issue (TBD) is not a T1 concern', () => {
    const entries = [makeEntry('iter-1', '1', null, undefined)]
    passesWithNoFailures(checkT1(entries))
  })
})

// ---------- T2: orphan-task --------------------------------------------------

describe('T2: orphan-task', () => {
  it('pass — open labeled issue appears in topology', () => {
    const openIssues = new Map([['iter-1', [101]]])
    const topology = new Map([['iter-1', new Set([101])]])
    passesWithNoFailures(checkT2(openIssues, topology))
  })

  it('fail — open labeled issue missing from topology', () => {
    const openIssues = new Map([['iter-1', [999]]])
    const topology = new Map([['iter-1', new Set([101])]])
    const r = checkT2(openIssues, topology)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.issue).toBe(999)
    expect(r.failures[0]!.tranche).toBe('iter-1')
    expect(r.failures[0]!.reason).toMatch(/does not appear in the topology/)
  })

  it('pass — empty open issues for a tranche', () => {
    const openIssues = new Map([['iter-1', []]])
    const topology = new Map([['iter-1', new Set([101])]])
    passesWithNoFailures(checkT2(openIssues, topology))
  })

  it('fail — topology for that slug is empty (tranche file has no matching tasks)', () => {
    const openIssues = new Map([['iter-1', [101]]])
    const topology = new Map<string, Set<number>>() // no entry for iter-1
    const r = checkT2(openIssues, topology)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.issue).toBe(101)
  })

  it('backward compat — ciTrancheSlug unset reports gaps across every tranche', () => {
    const openIssues = new Map([
      ['iter-1', [101]],
      ['iter-2', [355]]
    ])
    const topology = new Map([
      ['iter-1', new Set([101])],
      ['iter-2', new Set<number>()]
    ])
    const r = checkT2(openIssues, topology)
    expect(r.status).toBe('fail')
    expect(r.failures.map((f) => f.tranche)).toEqual(['iter-2'])
  })

  it('pass — ciTrancheSlug scopes check: gap in OTHER tranche is not reported', () => {
    // Reproduces a real incident: a PR against one tranche
    // must not fail T2 because a different tranche has an unrelated gap.
    const openIssues = new Map([
      ['sample-tranche-v1', [19]],
      ['herald-hardening-v1', [355, 356]]
    ])
    const topology = new Map([
      ['sample-tranche-v1', new Set([19])],
      ['herald-hardening-v1', new Set<number>()] // genuine gap — not this PR's concern
    ])
    passesWithNoFailures(checkT2(openIssues, topology, 'sample-tranche-v1'))
  })

  it('fail — ciTrancheSlug scopes check: gap in SAME tranche still fails', () => {
    const openIssues = new Map([
      ['sample-tranche-v1', [999]],
      ['herald-hardening-v1', [355]]
    ])
    const topology = new Map([
      ['sample-tranche-v1', new Set<number>()], // genuine gap in the scoped tranche
      ['herald-hardening-v1', new Set<number>()] // also a gap, but out of scope
    ])
    const r = checkT2(openIssues, topology, 'sample-tranche-v1')
    expect(r.status).toBe('fail')
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]!.tranche).toBe('sample-tranche-v1')
    expect(r.failures[0]!.issue).toBe(999)
  })
})

// ---------- T2 point-of-power relocation --------------------

describe('scopeT2ToPlanPr — T2 relocation (T2 relocation)', () => {
  it('reproduces the #363 incident, then shows the fix: a failing T2 is demoted to info for a non-plan (task) PR', () => {
    const openIssues = new Map([['sample-tranche-v1', [364, 365]]])
    const topology = new Map([['sample-tranche-v1', new Set([19])]]) // the two open Issues are not yet in topology
    const raw = checkT2(openIssues, topology, 'sample-tranche-v1')
    expect(raw.status).toBe('fail') // checkT2 itself is untouched — still detects the gap

    const scoped = scopeT2ToPlanPr(raw, false) // task PR — cannot cause or cure this gap
    expect(scoped.status).toBe('info')
    expect(scoped.failures).toEqual(raw.failures) // findings stay visible, never omitted
    expect(scoped.note).toMatch(/non-blocking outside plan PRs/)
  })

  it('leaves a failing T2 blocking for a plan PR (the only PR kind that can fix the gap)', () => {
    const openIssues = new Map([['sample-tranche-v1', [364]]])
    const topology = new Map([['sample-tranche-v1', new Set<number>()]])
    const raw = checkT2(openIssues, topology, 'sample-tranche-v1')
    expect(raw.status).toBe('fail')

    const scoped = scopeT2ToPlanPr(raw, true)
    expect(scoped).toEqual(raw)
  })

  it('leaves a passing T2 untouched regardless of PR kind', () => {
    const openIssues = new Map([['sample-tranche-v1', [19]]])
    const topology = new Map([['sample-tranche-v1', new Set([19])]])
    const raw = checkT2(openIssues, topology, 'sample-tranche-v1')
    expect(raw.status).toBe('pass')

    expect(scopeT2ToPlanPr(raw, false)).toEqual(raw)
    expect(scopeT2ToPlanPr(raw, true)).toEqual(raw)
  })
})

// ---------- R1: missing-rationale-field (planner→brief gate) -----------

const FULL_RATIONALE_BODY = `
**Boundary** — test boundary
**Sizing** — test sizing
**Project(s) + blast radius** — sample
**Dependency rationale** — none
**Traps to avoid** — none
**Suggested agent-class** — high
**Stop-and-escalate** — none
**Docs to keep coherent** — none
`

const MISSING_TRAPS_BODY = `
**Boundary** — test boundary
**Sizing** — test sizing
**Project(s) + blast radius** — sample
**Dependency rationale** — none
**Suggested agent-class** — high
**Stop-and-escalate** — none
**Docs to keep coherent** — none
`

/**
 * A complete rationale declaring an unregistered project on the **line-anchored
 * `**Project:**` footer field** — the site `projectsFromBody` reads and the only
 * site a task actually declares its projects. The earlier fixture put the name
 * inside the prose `**Project(s) + blast radius**` heading, a shape no live Issue
 * has, so this test passed vacuously while R1's registry half was inert.
 */
const UNREGISTERED_PROJECT_BODY = `
**Boundary** — test boundary
**Sizing** — test sizing
**Project(s) + blast radius** — sample-core, sample-types, vinaya
**Dependency rationale** — none
**Traps to avoid** — none
**Suggested agent-class** — high
**Stop-and-escalate** — none
**Docs to keep coherent** — none

**Project:** sample-core, sample-types, vinaya
`

function makeForgeIssue(number: number, body: string, labels: string[] = ['vinaya/tranche:iter-1']): ForgeIssue {
  return { number, body, labels }
}

describe('R1: missing-rationale-field', () => {
  it('pass — complete rationale Issue passes', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(101, FULL_RATIONALE_BODY)]]])
    passesWithNoFailures(checkR1(issuesBySlug, new Set()))
  })

  it('fail — Issue missing a field is named in the message', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(102, MISSING_TRAPS_BODY)]]])
    const r = checkR1(issuesBySlug, new Set())
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.issue).toBe(102)
    expect(r.failures[0]!.tranche).toBe('iter-1')
    expect(r.failures[0]!.reason).toMatch(/Traps to avoid/)
  })

  it('grandfathered failure → info note, not a blocking fail', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(103, MISSING_TRAPS_BODY)]]])
    const r = checkR1(issuesBySlug, new Set([103]))
    expect(r.status).toBe('info')
    expect(r.failures[0]!.grandfathered).toBe(true)
    expect(r.note).toMatch(/grandfathered/)
  })

  it('non-task Issue (no vinaya/tranche: label) is ignored', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(104, MISSING_TRAPS_BODY, ['bug'])]]])
    passesWithNoFailures(checkR1(issuesBySlug, new Set()))
  })

  // The registry half — the ring-1 re-run of the ring-0 project-registry gate,
  // for Issues edited by an ungated writer or predating the gate.
  it('fail — a complete rationale whose Project: names an unregistered project', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(105, UNREGISTERED_PROJECT_BODY)]]])
    const r = checkR1(issuesBySlug, new Set(), ['sample-core', 'vinaya'])
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.issue).toBe(105)
    expect(r.failures[0]!.reason).toMatch(/sample-types/)
  })

  it('pass — the same body once every declared project is registered', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(105, UNREGISTERED_PROJECT_BODY)]]])
    passesWithNoFailures(checkR1(issuesBySlug, new Set(), ['sample-core', 'sample-types', 'vinaya']))
  })

  it('registry half is dormant when no registry is passed — prior R1 behaviour is unchanged', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(105, UNREGISTERED_PROJECT_BODY)]]])
    passesWithNoFailures(checkR1(issuesBySlug, new Set()))
  })

  // task 17, O2 — Parts coverage joins the sweep.
  it('fail — a Part citing an Objective id the Issue never defines', () => {
    const body = `${FULL_RATIONALE_BODY}\n\n## Objectives\n\nO1. Thing.\n\n## Parts\n\nPart 1 (O9) — does the thing.\n`
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(106, body)]]])
    const r = checkR1(issuesBySlug, new Set())
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.issue).toBe(106)
    expect(r.failures[0]!.reason).toMatch(/Parts/)
  })

  it('pass — a Part citing a real Objective id', () => {
    const body = `${FULL_RATIONALE_BODY}\n\n## Objectives\n\nO1. Thing.\n\n## Parts\n\nPart 1 (O1) — does the thing.\n`
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(106, body)]]])
    passesWithNoFailures(checkR1(issuesBySlug, new Set()))
  })
})

// ---------- R2: surface-excludes-bound-doc -------------------------------

const CONTRADICTING_SURFACE_BODY = '## Surface\n\nin: apps/cli/src/lib\nout: apps/cli/specs\n'
const NON_CONTRADICTING_SURFACE_BODY = '## Surface\n\nin: apps/cli/src/lib, apps/cli/specs\nout: —\n'
const DOC_OWNERS_MANIFEST = 'apps/cli/src/lib/**  apps/cli/specs/surface.md\n'

describe('R2: surface-excludes-bound-doc', () => {
  it('fail — an open task Issue whose Surface contradicts a doc-owners binding is named', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(201, CONTRADICTING_SURFACE_BODY)]]])
    const r = checkR2(issuesBySlug, DOC_OWNERS_MANIFEST)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.issue).toBe(201)
    expect(r.failures[0]!.tranche).toBe('iter-1')
    expect(r.failures[0]!.reason).toMatch(/apps\/cli\/specs\/surface\.md/)
  })

  it('pass — a Surface that keeps the bound doc inside `in:`', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(202, NON_CONTRADICTING_SURFACE_BODY)]]])
    passesWithNoFailures(checkR2(issuesBySlug, DOC_OWNERS_MANIFEST))
  })

  it('non-task Issue (no vinaya/tranche: label) is ignored', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(203, CONTRADICTING_SURFACE_BODY, ['bug'])]]])
    passesWithNoFailures(checkR2(issuesBySlug, DOC_OWNERS_MANIFEST))
  })

  it('dormant when `.vinaya/doc-owners` is absent — prior stock never flips red', () => {
    const issuesBySlug = new Map([['iter-1', [makeForgeIssue(204, CONTRADICTING_SURFACE_BODY)]]])
    passesWithNoFailures(checkR2(issuesBySlug, null))
  })
})

// ---------- R3: pinned-file collision ------------------------------------------

const TRACKED = ['apps/cli/src/lib/a.ts', 'apps/cli/src/lib/b.ts', 'apps/cli/src/lib/c.ts', 'apps/cli/src/lib/sub/d.ts']
const [FA, FB, FC, FD] = TRACKED as [string, string, string, string]

/** The write gate's own peer builder over the fixture's tracked files — what the sweep is given in production. */
const peersOf = (issues: Parameters<typeof buildCollisionPeers>[2]) =>
  buildCollisionPeers('issues-and-pull-requests', null, issues, [], TRACKED, null)

function collisionBody(
  surfaceIn: string,
  pins: string[],
  edges: { conflicts?: string; depends?: string } = {}
): string {
  return [
    '## Surface',
    '',
    `in: ${surfaceIn}`,
    'out: —',
    '',
    "## Task Issue — Planner's rationale",
    '',
    `**Boundary** — Pinned files: ${pins.map((p) => `\`${p}\``).join(', ')}. Out: nothing.`,
    '',
    `**Dependency rationale** — \`Depends-on: ${edges.depends ?? '—'}\`; \`Conflicts-with: ${edges.conflicts ?? '—'}\`.`
  ].join('\n')
}

function makeGhIssue(opts: {
  number: number
  body: string
  labels?: string[]
  milestone?: string | null
  state?: 'OPEN' | 'CLOSED'
}): GhIssue {
  return {
    number: opts.number,
    title: `Issue ${opts.number}`,
    body: opts.body,
    state: opts.state ?? 'OPEN',
    labels: (opts.labels ?? ['vinaya/tranche:iter-1']).map((name) => ({ name })),
    milestone:
      opts.milestone === undefined ? { title: 'M1' } : opts.milestone === null ? null : { title: opts.milestone }
  }
}

const pair = (a: GhIssue, b: GhIssue) =>
  new Map([
    ['iter-1', [a]],
    ['iter-2', [b]]
  ])

describe('R3: pinned-file collision', () => {
  it('pass — a folder and its subfolder in one Milestone sharing two pinned files run in parallel: no surface overlap, no failure', () => {
    const a = makeGhIssue({ number: 301, body: collisionBody('apps/cli/src/lib', [FA, FB, FC]) })
    const b = makeGhIssue({
      number: 302,
      body: collisionBody('apps/cli/src/lib/sub', [FA, FB, FD]),
      labels: ['vinaya/tranche:iter-2']
    })
    const r = checkR3(pair(a, b), peersOf, DEFAULT_COLLISION_THRESHOLD)
    passesWithNoFailures(r)
    expect(JSON.stringify(r)).not.toMatch(/surface-overlap/)
  })

  it('pass — the same folder sharing no pinned file', () => {
    const a = makeGhIssue({ number: 303, body: collisionBody('apps/cli/src/lib', [FA]) })
    const b = makeGhIssue({
      number: 304,
      body: collisionBody('apps/cli/src/lib', [FB]),
      labels: ['vinaya/tranche:iter-2']
    })
    passesWithNoFailures(checkR3(pair(a, b), peersOf, DEFAULT_COLLISION_THRESHOLD))
  })

  it('fail — three shared pinned files and no Conflicts-with: both Issues are reported as a collision', () => {
    const a = makeGhIssue({ number: 305, body: collisionBody('apps/cli/src/lib', [FA, FB, FC]) })
    const b = makeGhIssue({
      number: 306,
      body: collisionBody('apps/cli/src/lib', [FA, FB, FC]),
      labels: ['vinaya/tranche:iter-2']
    })
    const r = checkR3(pair(a, b), peersOf, DEFAULT_COLLISION_THRESHOLD)
    expect(r.status).toBe('fail')
    expect(r.failures.map((f) => f.issue).sort()).toEqual([305, 306])
    expect(r.failures.every((f) => f.code === 'file-collision')).toBe(true)
    expect(r.failures[0]!.reason).toMatch(/file collision/)
  })

  it('fail — the collision is found across Milestones, as the write gate finds it', () => {
    const a = makeGhIssue({ number: 307, body: collisionBody('apps/cli/src/lib', [FA, FB, FC]), milestone: 'M1' })
    const b = makeGhIssue({
      number: 308,
      body: collisionBody('apps/cli', [FA, FB, FC]),
      labels: ['vinaya/tranche:iter-2'],
      milestone: null
    })
    expect(checkR3(pair(a, b), peersOf, DEFAULT_COLLISION_THRESHOLD).status).toBe('fail')
  })

  it('pass — three shared pinned files, but one names the other in Conflicts-with (either direction)', () => {
    const a = makeGhIssue({ number: 309, body: collisionBody('apps/cli/src/lib', [FA, FB, FC], { conflicts: '310' }) })
    const b = makeGhIssue({
      number: 310,
      body: collisionBody('apps/cli/src/lib', [FA, FB, FC]),
      labels: ['vinaya/tranche:iter-2']
    })
    passesWithNoFailures(checkR3(pair(a, b), peersOf, DEFAULT_COLLISION_THRESHOLD))
  })

  it('pass — a CLOSED Issue is never compared', () => {
    const a = makeGhIssue({ number: 311, body: collisionBody('apps/cli/src/lib', [FA, FB, FC]), state: 'CLOSED' })
    const b = makeGhIssue({
      number: 312,
      body: collisionBody('apps/cli/src/lib', [FA, FB, FC]),
      labels: ['vinaya/tranche:iter-2']
    })
    passesWithNoFailures(checkR3(pair(a, b), peersOf, DEFAULT_COLLISION_THRESHOLD))
  })

  it('agrees with the write gate on the same pair: the sweep fails exactly when the rule refuses', () => {
    for (const [pinsA, pinsB] of [
      [
        [FA, FB],
        [FA, FB, FD]
      ],
      [
        [FA, FB, FC],
        [FA, FB, FC]
      ]
    ] as const) {
      const a = makeGhIssue({ number: 313, body: collisionBody('apps/cli/src/lib', [...pinsA]) })
      const b = makeGhIssue({
        number: 314,
        body: collisionBody('apps/cli/src/lib', [...pinsB]),
        labels: ['vinaya/tranche:iter-2']
      })
      const peers = peersOf(
        [a, b].map((i) => ({ number: i.number, body: i.body ?? '', labels: i.labels, title: i.title }))
      )
      const subject = peers.find((p) => p.ref === '313')!
      const gate = checkFileCollisions(subject, peers, DEFAULT_COLLISION_THRESHOLD)
      const sweep = checkR3(pair(a, b), peersOf, DEFAULT_COLLISION_THRESHOLD)
      expect(sweep.failures.some((f) => f.issue === 313)).toBe(gate.refusals.length > 0)
    }
  })
})

// ---------- T3: tbd-in-active-tranche --------------------------------------

describe('T3: tbd-in-active-tranche', () => {
  it('pass — active tranche with all issue numbers present', () => {
    const entries = [makeEntry('iter-1', '1', 101, undefined, false)]
    passesWithNoFailures(checkT3(entries))
  })

  it('fail — active tranche with null issue', () => {
    const entries = [makeEntry('iter-1', '1', null, undefined, false)]
    const r = checkT3(entries)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.task).toBe('1')
    expect(r.failures[0]!.reason).toMatch(/TBD/)
  })

  it('pass — archived tranche with null issue is not a T3 concern', () => {
    const entries = [makeEntry('iter-1', '1', null, undefined, true)]
    passesWithNoFailures(checkT3(entries))
  })

  it('pass — ciTrancheSlug scopes check: null issue in OTHER tranche is skipped', () => {
    const entries = [makeEntry('vada-production-v1', '6a', null, undefined, false)]
    // Running CI gate for this tranche → only this tranche's T3 matters
    passesWithNoFailures(checkT3(entries, 'example-tranche-v1'))
  })

  it('fail — ciTrancheSlug scopes check: null issue in SAME tranche still fails', () => {
    const entries = [makeEntry('example-tranche-v1', '99', null, undefined, false)]
    const r = checkT3(entries, 'example-tranche-v1')
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.task).toBe('99')
  })

  it('info — null issue in tranche whose tasks have pre-cutoff closedAt is grandfathered', () => {
    const tbdEntry = makeEntry('vada-production-v1', '6a', null, undefined, false)
    const resolvedEntry = makeEntry(
      'vada-production-v1',
      '4',
      175,
      makeFacts({ issueState: 'closed', closedAt: '2026-06-20T00:00:00Z' }),
      false
    )
    const r = checkT3([tbdEntry], null, [tbdEntry, resolvedEntry])
    expect(r.status).toBe('info')
    expect(r.failures[0]!.grandfathered).toBe(true)
  })

  it('fail — null issue in tranche with no pre-cutoff dates is NOT grandfathered', () => {
    const tbdEntry = makeEntry('new-iter', '1', null, undefined, false)
    // Enriched entries show the tranche has only post-cutoff activity
    const resolvedEntry = makeEntry(
      'new-iter',
      '2',
      300,
      makeFacts({ issueState: 'closed', closedAt: '2026-08-01T00:00:00Z' }),
      false
    )
    const r = checkT3([tbdEntry], null, [tbdEntry, resolvedEntry])
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.grandfathered).toBe(false)
  })

  it('info (never fail) — #TBD in a tranche whose forge snapshot fetch failed entirely', () => {
    // Simulates total forge failure: every entry in the tranche has facts: undefined,
    // and the tranche's slug is in forgeUnavailableSlugs (snapshotsBySlug never had it).
    const tbdEntry = makeEntry('down-iter', '1', null, undefined, false)
    const otherEntry = makeEntry('down-iter', '2', 500, undefined, false)
    const forgeUnavailableSlugs = new Set(['down-iter'])
    const r = checkT3([tbdEntry], null, [tbdEntry, otherEntry], forgeUnavailableSlugs)
    expect(r.status).toBe('info')
    expect(r.failures[0]!.grandfathered).toBe(true)
    expect(r.failures[0]!.reason).toMatch(/forge data.*unavailable/)
  })

  it('fail — #TBD in a tranche whose forge WAS available, with no pre-cutoff activity (regression guard)', () => {
    // Same undefined-facts shape as the case above, but the tranche is NOT in
    // forgeUnavailableSlugs (forge was available; there just happened to be no
    // pre-cutoff activity). Must still fail — the carve-out must not leak here.
    const tbdEntry = makeEntry('up-iter', '1', null, undefined, false)
    const otherEntry = makeEntry('up-iter', '2', 500, undefined, false)
    const forgeUnavailableSlugs = new Set<string>()
    const r = checkT3([tbdEntry], null, [tbdEntry, otherEntry], forgeUnavailableSlugs)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.grandfathered).toBe(false)
  })

  it("BUG (preserved, not fixed): T3 grandfather proxy uses ANY task in the tranche, not the specific #TBD task's own history", () => {
    // A #TBD task in a tranche is grandfathered as long as *some other task*
    // in the same tranche has a pre-cutoff date — even if the #TBD task
    // itself was added long after COHERENCE_ENFORCED_FROM. This is the
    // "branch-scoping proxy" the brief calls out as a known bug to preserve,
    // not fix (a separate task's job).
    const freshTbd = makeEntry('mixed-iter', 'new-task', null, undefined, false)
    const oldResolved = makeEntry(
      'mixed-iter',
      'old-task',
      50,
      makeFacts({ issueState: 'closed', closedAt: '2026-01-01T00:00:00Z' }),
      false
    )
    const r = checkT3([freshTbd], null, [freshTbd, oldResolved])
    expect(r.status).toBe('info')
    expect(r.failures[0]!.grandfathered).toBe(true)
  })
})

// ---------- D1: dispatched-on-unmet-deps -------------------------------------

describe('D1: dispatched-on-unmet-deps', () => {
  it('pass — open PR task with all deps closed (by issue ref)', () => {
    const dep = makeEntry('iter-1', '1', 100, makeFacts({ issueState: 'closed' }))
    const main = makeEntry('iter-1', '2', 200, makeFacts({ prState: 'open' }), false, ['#100'])
    const issueMap = new Map([[100, dep]])
    const taskMap = new Map<string, TaskEntry>()
    passesWithNoFailures(checkD1([main, dep], issueMap, taskMap))
  })

  it('fail — open PR task with open dep (by issue ref)', () => {
    const dep = makeEntry('iter-1', '1', 100, makeFacts({ issueState: 'open' }))
    const main = makeEntry('iter-1', '2', 200, makeFacts({ prState: 'open' }), false, ['#100'])
    const issueMap = new Map([[100, dep]])
    const taskMap = new Map<string, TaskEntry>()
    const r = checkD1([main, dep], issueMap, taskMap)
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.task).toBe('2')
    expect(r.failures[0]!.reason).toMatch(/open/)
  })

  it('pass — open PR task with all deps closed (by task ID ref in same tranche)', () => {
    const dep = makeEntry('iter-1', '1', 100, makeFacts({ issueState: 'closed' }))
    const main = makeEntry('iter-1', '2', 200, makeFacts({ prState: 'open' }), false, ['1'])
    const issueMap = new Map([[100, dep]])
    const taskMap = new Map([['iter-1/1', dep]])
    passesWithNoFailures(checkD1([main, dep], issueMap, taskMap))
  })

  it('fail — open PR task with open dep (by task ID ref)', () => {
    const dep = makeEntry('iter-1', '1', 100, makeFacts({ issueState: 'open' }))
    const main = makeEntry('iter-1', '2', 200, makeFacts({ prState: 'open' }), false, ['1'])
    const issueMap = new Map([[100, dep]])
    const taskMap = new Map([['iter-1/1', dep]])
    const r = checkD1([main, dep], issueMap, taskMap)
    expect(r.status).toBe('fail')
  })

  it('skip — task with no open PR is not a D1 concern', () => {
    const dep = makeEntry('iter-1', '1', 100, makeFacts({ issueState: 'open' }))
    const main = makeEntry('iter-1', '2', 200, makeFacts({ prState: 'none' }), false, ['#100'])
    const issueMap = new Map([[100, dep]])
    const taskMap = new Map<string, TaskEntry>()
    passesWithNoFailures(checkD1([main, dep], issueMap, taskMap))
  })

  it('skip — unknown dep (not in maps) does not trip D1', () => {
    const main = makeEntry('iter-1', '2', 200, makeFacts({ prState: 'open' }), false, ['#999'])
    const r = checkD1([main], new Map(), new Map())
    passesWithNoFailures(r)
  })

  it('skip — entry with no facts at all (forge unavailable) is never flagged', () => {
    // Without facts there is no `prState`, so D1 cannot know the task was
    // dispatched at all — an outage must not manufacture a dispatch finding.
    const dep = makeEntry('iter-1', '1', 100, makeFacts({ issueState: 'open' }))
    const main = makeEntry('iter-1', '2', 200, undefined, false, ['#100'])
    passesWithNoFailures(checkD1([main, dep], new Map([[100, dep]]), new Map()))
  })

  it('fail — an unresolved dep Issue number renders as `#?` rather than `#undefined`', () => {
    // The dep resolves to a task-ID entry whose own topology row has no Issue
    // number yet (#TBD). It is still un-closed, so D1 still fires — the message
    // must degrade to `#?`, never leak `null`/`undefined` into the report.
    const dep = makeEntry('iter-1', '1', null, makeFacts({ issueState: 'open' }))
    const main = makeEntry('iter-1', '2', 200, makeFacts({ prState: 'open' }), false, ['1'])
    const r = checkD1([main, dep], new Map(), new Map([['iter-1/1', dep]]))
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.reason).toContain('(issue #?)')
  })

  it("fail — a bare `<taskId>` key resolves via resolveDepEntry's second lookup", () => {
    // `resolveDepEntry` tries `<slug>/<taskId>` first, then a bare `<taskId>` key.
    //
    // UNREACHABLE FROM EVERY IN-REPO CALLER, and this test does not pretend
    // otherwise. Both producers of `taskToEntry` key exclusively by
    // `<slug>/<taskId>` — `bin/verify-coherence.ts:680` keys by each entry's own
    // `trancheSlug`, and `harness/processes/vinaya-strict/checks/bin/check-coherence.ts:149` keys
    // every entry by the CURRENT branch's slug. Neither ever emits a bare key,
    // so the fallback below cannot fire in production; the map here is
    // hand-built to reach it. Do not read this case as coverage of
    // cross-tranche `depends-on` resolution: that is genuinely broken at BOTH
    // call sites (a `depends-on: <taskId>` naming another tranche's task
    // resolves to `undefined` and D1 silently passes it, with or without this
    // fallback). Reported as a defect in the PR body, not fixed here — the
    // fix belongs to `bin/`/`apps/cli`, outside this brief's surface.
    const dep = makeEntry('other-tranche', '7', 700, makeFacts({ issueState: 'open' }))
    const main = makeEntry('iter-1', '2', 200, makeFacts({ prState: 'open' }), false, ['7'])
    const r = checkD1([main, dep], new Map(), new Map([['7', dep]]))
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.task).toBe('2')
    expect(r.failures[0]!.reason).toContain('(issue #700)')
  })
})

// ---------- L1: stale-active-tranche ---------------------------------------

describe('L1: stale-active-tranche (advisory — info, never fail)', () => {
  it('info + finding — active tranche with all issues closed', () => {
    const f = makeTrancheFile('iter-1', false)
    const entries = f.tranche.tasks.map((t) =>
      makeEntry('iter-1', t.id, t.issue, makeFacts({ issueState: 'closed' }), false)
    )
    const entriesBySlug = new Map([['iter-1', entries]])
    const r = checkL1([f], entriesBySlug)
    expect(r.status).toBe('info')
    expect(r.failures[0]!.tranche).toBe('iter-1')
    expect(r.failures[0]!.reason).toMatch(/consider archiving/)
  })

  it('info + no findings — active tranche with at least one open issue', () => {
    const f = makeTrancheFile('iter-1', false)
    const entries = [
      makeEntry('iter-1', '1', 101, makeFacts({ issueState: 'closed' })),
      makeEntry('iter-1', '2', 102, makeFacts({ issueState: 'open' }))
    ]
    const entriesBySlug = new Map([['iter-1', entries]])
    const r = checkL1([f], entriesBySlug)
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(0)
  })

  it('info + no findings — archived tranche is not an L1 concern', () => {
    const f = makeTrancheFile('iter-arch', true)
    const entries = f.tranche.tasks.map((t) =>
      makeEntry('iter-arch', t.id, t.issue, makeFacts({ issueState: 'closed' }), true)
    )
    const r = checkL1([f], new Map([['iter-arch', entries]]))
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(0)
  })

  it('info — a tranche absent from the entries map is skipped without suppressing its neighbours', () => {
    // No entries at all for `iter-absent`. `every()` over an empty list is
    // vacuously true, so a naive implementation would report EVERY entry-less
    // tranche as "all closed, archive it". The empty-guard is what stops that.
    // Paired with a second tranche that SHOULD report, so this asserts the skip
    // is scoped to the absent slug rather than "empty in, empty out".
    const absent = makeTrancheFile('iter-absent', false)
    const reporting = makeTrancheFile('iter-closed', false)
    const entries = [makeEntry('iter-closed', '1', 101, makeFacts({ issueState: 'closed' }))]
    const r = checkL1([absent, reporting], new Map([['iter-closed', entries]]))
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]!.tranche).toBe('iter-closed')
  })

  it('info + no findings — active tranche whose every entry lacks facts is skipped', () => {
    // Same vacuous-truth trap reached the other way: the tranche has tasks, but
    // a forge outage left all of them factless. An outage is not a finding.
    const f = makeTrancheFile('iter-1', false)
    const entries = [makeEntry('iter-1', '1', 101, undefined), makeEntry('iter-1', '2', 102, undefined)]
    const r = checkL1([f], new Map([['iter-1', entries]]))
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(0)
  })
})

// ---------- L2: premature-archive --------------------------------------------

describe('L2: premature-archive (advisory — info, never fail)', () => {
  it('info + finding — archived tranche with open task issue', () => {
    const f = makeTrancheFile('iter-arch', true)
    const entries = [makeEntry('iter-arch', '1', 101, makeFacts({ issueState: 'open' }), true)]
    const entriesBySlug = new Map([['iter-arch', entries]])
    const r = checkL2([f], entriesBySlug)
    expect(r.status).toBe('info')
    expect(r.failures[0]!.tranche).toBe('iter-arch')
    expect(r.failures[0]!.reason).toMatch(/premature archive/)
  })

  it('info + no findings — archived tranche with all issues closed', () => {
    const f = makeTrancheFile('iter-arch', true)
    const entries = [makeEntry('iter-arch', '1', 101, makeFacts({ issueState: 'closed' }), true)]
    const r = checkL2([f], new Map([['iter-arch', entries]]))
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(0)
  })

  it('info + no findings — active tranche is not an L2 concern', () => {
    const f = makeTrancheFile('iter-active', false)
    const entries = [makeEntry('iter-active', '1', 101, makeFacts({ issueState: 'open' }), false)]
    const r = checkL2([f], new Map([['iter-active', entries]]))
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(0)
  })

  it('info — an archived tranche absent from the entries map is skipped without suppressing its neighbours', () => {
    // Same shape as L1's: the `?? []` fallback must skip only the slug with no
    // entries, not swallow a real premature-archive finding in a sibling.
    const absent = makeTrancheFile('iter-absent', true)
    const reporting = makeTrancheFile('iter-premature', true)
    const entries = [makeEntry('iter-premature', '1', 101, makeFacts({ issueState: 'open' }), true)]
    const r = checkL2([absent, reporting], new Map([['iter-premature', entries]]))
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]!.tranche).toBe('iter-premature')
  })

  it('info + no findings — a factless entry in an archived tranche is never flagged', () => {
    // `issueState` is unknown during a forge outage. L2 must not read "not
    // closed" as "open" and report a premature archive that may not exist.
    const f = makeTrancheFile('iter-arch', true)
    const entries = [makeEntry('iter-arch', '1', 101, undefined, true)]
    const r = checkL2([f], new Map([['iter-arch', entries]]))
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(0)
  })

  it('info + finding — an open task-Issue with no Issue number renders as `#?`', () => {
    // A #TBD row inside an archived tranche is still a premature-archive signal.
    // The message degrades to `#?` rather than leaking `null` into the report.
    const f = makeTrancheFile('iter-arch', true)
    const entries = [makeEntry('iter-arch', '1', null, makeFacts({ issueState: 'open' }), true)]
    const r = checkL2([f], new Map([['iter-arch', entries]]))
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]!.reason).toContain('open task-Issue #? (premature archive)')
  })
})

// ---------- L3: active-tranche-count (informational) -----------------------

describe('L3: active-tranche-count', () => {
  it('info — lists active tranches by name', () => {
    const files = [makeTrancheFile('alpha', false), makeTrancheFile('beta', false), makeTrancheFile('archived', true)]
    const r = checkL3(files)
    expect(r.status).toBe('info')
    expect(r.note).toMatch(/2 active/)
    expect(r.note).toMatch(/alpha/)
    expect(r.note).toMatch(/beta/)
    expect(r.note).not.toMatch(/archived/)
  })

  it('info — zero active tranches', () => {
    const r = checkL3([makeTrancheFile('arch', true)])
    expect(r.status).toBe('info')
    expect(r.note).toMatch(/0 active/)
  })
})

// ---------- L4: Issue-level Milestone-attachment drift (advisory) ------------

describe('L4: Issue-level Milestone-attachment drift', () => {
  it('info, clean — every open Issue in an active tranche is attached to the matching Milestone', () => {
    const r = checkL4(
      ['review-sample-v1'],
      [{ tranche: 'review-sample-v1', issue: 1, milestoneTitle: 'review-sample-v1' }]
    )
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(0)
    expect(r.note).toBeUndefined()
  })

  it('flags an Issue in an active tranche with no milestone attached at all', () => {
    const r = checkL4(
      ['vinaya-studio-v1'],
      [
        { tranche: 'vinaya-studio-v1', issue: 10, milestoneTitle: null },
        { tranche: 'vinaya-studio-v1', issue: 11, milestoneTitle: null },
        { tranche: 'vinaya-studio-v1', issue: 12, milestoneTitle: null }
      ]
    )
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(3)
    expect(r.failures[0]?.reason).toMatch(/no GitHub-native milestone attached/)
    expect(r.note).toMatch(/3 open task-Issue/)
  })

  it('flags an Issue attached to the WRONG Milestone, naming which one', () => {
    const r = checkL4(
      ['review-sample-v1'],
      [{ tranche: 'review-sample-v1', issue: 5, milestoneTitle: 'some-other-tranche' }]
    )
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]?.reason).toMatch(/attached to Milestone "some-other-tranche" instead/)
  })

  it('never flags an Issue in a NON-active tranche (no open Milestone) — closed/archived tranches are out of scope', () => {
    const r = checkL4(
      ['review-sample-v1'], // only this one is active
      [{ tranche: 'other-sample-v1', issue: 99, milestoneTitle: null }]
    )
    expect(r.status).toBe('info')
    expect(r.failures).toHaveLength(0)
  })

  it('status is always info — never fails CI, matching L1/L2 advisory framing', () => {
    const r = checkL4(['x'], [{ tranche: 'x', issue: 1, milestoneTitle: null }])
    expect(r.status).toBe('info')
  })
})

// ---------- L5: active tranche, all Issues closed (forge-native L1; authoritative) ----

describe('L5: active-tranche-all-closed (promoted to authoritative — fail, blocks CI)', () => {
  it('fail + finding — active tranche whose every task Issue is closed', () => {
    const entries = [
      makeEntry('iter-5', '1', 101, makeFacts({ issueState: 'closed' })),
      makeEntry('iter-5', '2', 102, makeFacts({ issueState: 'closed' }))
    ]
    const r = checkL5(['iter-5'], new Map([['iter-5', entries]]))
    expect(r.status).toBe('fail')
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]?.tranche).toBe('iter-5')
    expect(r.failures[0]?.reason).toMatch(/Every task Issue is closed/)
  })

  it('pass + no findings — at least one task Issue still open', () => {
    const entries = [
      makeEntry('iter-5', '1', 101, makeFacts({ issueState: 'closed' })),
      makeEntry('iter-5', '2', 102, makeFacts({ issueState: 'open' }))
    ]
    const r = checkL5(['iter-5'], new Map([['iter-5', entries]]))
    expect(r.status).toBe('pass')
    expect(r.failures).toHaveLength(0)
  })

  it('skips a slug whose facts are all unavailable — a forge outage is not a finding', () => {
    const entries = [makeEntry('iter-5', '1', 101, undefined)]
    const r = checkL5(['iter-5'], new Map([['iter-5', entries]]))
    expect(r.status).toBe('pass')
    expect(r.failures).toHaveLength(0)
  })

  it('skips a slug with no entries at all (no tasks with issues)', () => {
    const r = checkL5(['iter-5'], new Map())
    expect(r.status).toBe('pass')
    expect(r.failures).toHaveLength(0)
  })

  it('applies identically to a label-only tranche slug — no Milestone-attachment special-casing', () => {
    const entries = [makeEntry('label-only-v1', '1', 201, makeFacts({ issueState: 'closed' }))]
    const r = checkL5(['label-only-v1'], new Map([['label-only-v1', entries]]))
    expect(r.status).toBe('fail')
    expect(r.failures[0]?.tranche).toBe('label-only-v1')
  })
})

describe('extractClosesReferences', () => {
  it('picks up a bare Closes #N', () => {
    expect([...extractClosesReferences('Ships it. Closes #5')]).toEqual([5])
  })
  it('ignores a Closes #N inside an inline code span — GitHub would too', () => {
    expect(extractClosesReferences('The bug: `Closes #5` was backticked.').size).toBe(0)
  })
  it('ignores a Closes #N inside a fenced block but keeps a real bare one', () => {
    expect([...extractClosesReferences('Closes #5\n\n```\nExample: Closes #99\n```\n')]).toEqual([5])
  })
  it('reads only the VINAYA:CLOSES anchor and strips code within it', () => {
    const body = '<!-- VINAYA:CLOSES:START -->\nCloses #5\n<!-- VINAYA:CLOSES:END -->\n\nProse: Closes #99'
    expect([...extractClosesReferences(body)]).toEqual([5])
  })
  it('ignores a double-backtick code span but keeps a real bare ref (PR #617 review)', () => {
    expect([...extractClosesReferences('See ``Closes #99`` — real: Closes #5')]).toEqual([5])
  })
  it('does not over-strip a bare ref sitting between two inline code spans', () => {
    expect([...extractClosesReferences('Use `a` then Closes #5 and `b`.')]).toEqual([5])
  })
  it('accepts past-tense closed/fixed/resolved keywords', () => {
    expect([...extractClosesReferences('Fixed #5')]).toEqual([5])
  })
  it('ignores a Closes #N inside a CRLF fenced block (PR #617 security re-pass)', () => {
    expect(extractClosesReferences('```\r\nCloses #5\r\n```\r\n').size).toBe(0)
  })
  it('keeps a bare Closes #N in a CRLF body', () => {
    expect([...extractClosesReferences('Ships it. Closes #5\r\n')]).toEqual([5])
  })
  // Separator bound — must stay identical to `checkClosesNTopology`'s; the two gates
  // disagreeing about what counts as a reference is the bug class this PR closes.
  it('accepts separators up to the bound and rejects past it', () => {
    expect([...extractClosesReferences(`Closes${' '.repeat(8)}#5`)]).toEqual([5])
    expect(extractClosesReferences(`Closes${' '.repeat(40)}#5`).size).toBe(0)
  })
})

// ---------- D1: self-dependency guard ----------------------------------------

/**
 * Mirror of `dispatch-gate.ts`'s INTERNAL guard, on the second consumer of the
 * same parsed edges. A self-dependency is unsatisfiable by construction, so
 * "is not closed" would be a lie that reads as an ordinary unmet dependency.
 */
describe('D1: self-dependency is an INTERNAL parser bug, not an unmet dep', () => {
  it('fail — a task whose depends-on names its own task id in its own tranche', () => {
    const main = makeEntry('iter-1', '1', 100, makeFacts({ prState: 'open' }), false, ['1'])
    const r = checkD1([main], new Map(), new Map([['iter-1/1', main]]))
    expect(r.status).toBe('fail')
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]!.reason).toContain('INTERNAL:')
    expect(r.failures[0]!.reason).toContain('parser bug')
    expect(r.failures[0]!.reason).toContain('parseRationaleDeps')
  })

  it('fail — a task whose depends-on resolves to its own Issue number', () => {
    const main = makeEntry('iter-1', '1', 100, makeFacts({ prState: 'open' }), false, ['#100'])
    const r = checkD1([main], new Map([[100, main]]), new Map())
    expect(r.failures[0]!.reason).toContain('INTERNAL:')
  })

  it('never emits the ordinary "is not closed" wording for a self-dependency', () => {
    const main = makeEntry('iter-1', '1', 100, makeFacts({ prState: 'open' }), false, ['1'])
    const r = checkD1([main], new Map(), new Map([['iter-1/1', main]]))
    expect(r.failures[0]!.reason).not.toContain('is not closed')
  })

  it('an ordinary unclosed dependency still fails with the original wording', () => {
    const dep = makeEntry('iter-1', '1', 100, makeFacts({ issueState: 'open' }))
    const main = makeEntry('iter-1', '2', 200, makeFacts({ prState: 'open' }), false, ['#100'])
    const r = checkD1([main, dep], new Map([[100, dep]]), new Map())
    expect(r.status).toBe('fail')
    expect(r.failures[0]!.reason).toContain('is not closed')
    expect(r.failures[0]!.reason).not.toContain('INTERNAL:')
  })

  it('a same task id in a DIFFERENT tranche is a legitimate edge, not a self-dependency', () => {
    const dep = makeEntry('iter-2', '1', 300, makeFacts({ issueState: 'open' }))
    const main = makeEntry('iter-1', '1', 100, makeFacts({ prState: 'open' }), false, ['#300'])
    const r = checkD1([main, dep], new Map([[300, dep]]), new Map())
    expect(r.failures[0]!.reason).toContain('is not closed')
    expect(r.failures[0]!.reason).not.toContain('INTERNAL:')
  })
})
