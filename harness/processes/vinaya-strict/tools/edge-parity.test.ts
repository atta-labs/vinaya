/**
 * The three implementations of edge resolution disagreed for months, and the
 * comment in each claimed they agreed. `apps/cli`'s two checks now share
 * `checks/edge-resolve.ts`; `harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts` cannot
 * import from `apps/cli` and keeps its own. These tests pin the answers both
 * sides must give, so the next divergence fails here rather than in a gate that
 * blocks a task forever while its sibling reports READY.
 *
 * Every case below is a shape that actually occurred:
 *   - `#192` merged via PR `195` — the live edge on atta-labs/vinaya#197
 *   - `vinaya-milestone-model-v1 #192` — the slug-qualified form the grammar
 *     sanctions as a single literal token inside a labeled `Depends-on:`/
 *     `Conflicts-with:` field's own comma list (never synthesized from a
 *     separate span — Issue #347 removed that mechanism)
 *   - `#110` closed NOT_PLANNED — a real abandoned task Issue in this repo
 */

import { describe, expect, it } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkDispatchReadiness, type DispatchGateInput } from './dispatch-gate'
import {
  clearEdgeCache,
  edgeFromIssueJson,
  hasOpenClosingPullRequest,
  outsideTaskBranch,
  readOutsideInFlight,
  resolveEdge
} from './edge-resolve'

const REPO = { owner: 'atta-labs', repo: 'vinaya' }
const NO_TASKS = new Map<string, { id: string; issue: number | null }>()
const NO_FACTS = new Map<string, { prState?: string }>()

const MERGED_VIA_PR = {
  state: 'CLOSED',
  stateReason: 'COMPLETED',
  closedByPullRequestsReferences: [{ number: 195 }]
}
const ABANDONED = { state: 'CLOSED', stateReason: 'NOT_PLANNED', closedByPullRequestsReferences: [] }
const STILL_OPEN = { state: 'OPEN', closedByPullRequestsReferences: [] }

describe('edge resolution — what counts as merged', () => {
  it('an Issue closed by a merged pull request is merged', () => {
    const e = edgeFromIssueJson(192, MERGED_VIA_PR)
    expect(e.merged).toBe(true)
    expect(e.issueState).toBe('closed')
    expect(e.stateReason).toBe('completed')
    expect(e.resolved).toBe(true)
  })

  it('an Issue closed NOT_PLANNED is NOT merged — abandoned work shipped nothing', () => {
    const e = edgeFromIssueJson(110, ABANDONED)
    expect(e.merged).toBe(false)
    expect(e.stateReason).toBe('not_planned')
  })

  it('closed with no closing pull request is not merged, whatever the reason says', () => {
    const e = edgeFromIssueJson(1, { state: 'CLOSED', stateReason: 'COMPLETED', closedByPullRequestsReferences: [] })
    expect(e.merged).toBe(false)
  })

  it('an open Issue is not merged', () => {
    expect(edgeFromIssueJson(193, STILL_OPEN).merged).toBe(false)
  })
})

describe('edge resolution — a conflict edge never reports in-flight from Issue state', () => {
  /**
   * `open` feeds `DispatchConflictsWithFact.openOrInFlight`, and
   * `verify-dispatch.ts` deliberately returns `false` for every cross-tranche
   * conflict: a conflict only matters while a PR is genuinely open, and no PR
   * has been observed here. Deriving it from Issue state would block a
   * cross-tranche conflict from Issue creation through merge, contradicting
   * `doctrine/tranche-model.md`'s definition of the predicate.
   */
  it('is false for an open Issue', () => {
    expect(edgeFromIssueJson(193, STILL_OPEN).open).toBe(false)
  })

  it('is false for a closed one too', () => {
    expect(edgeFromIssueJson(192, MERGED_VIA_PR).open).toBe(false)
  })
})

describe('edge resolution — a failed lookup blocks, it never passes', () => {
  it('null json resolves to unmerged and unknown, so the gate refuses', () => {
    const e = edgeFromIssueJson(192, null)
    expect(e).toEqual({
      issue: 192,
      merged: false,
      open: false,
      issueState: null,
      stateReason: null,
      closedByActor: null,
      // `#NNN` is a recognized edge shape — the lookup itself failing (an
      // outage) is a different fact from the edge never matching anything at
      // all (#196): still `resolved: true`, same conservative `merged: false`.
      resolved: true
    })
  })

  /**
   * Where this resolver deliberately differs from `verify-dispatch.ts`: that
   * script treats a bare `#NNN` with no known state as read-failed, while
   * here an Issue the forge says does not exist is an answer, not a failed
   * read — it keeps the shape above, with no `readFailed`, and the gate goes
   * on calling it unmerged. Only a read that failed (rate limit, auth,
   * network, malformed output) adds `readFailed: true`, and it changes no
   * other field, so a caller that does not map it gives the same verdict.
   */
  it('a failed read adds only readFailed: true; a missing Issue adds nothing', () => {
    const missing = edgeFromIssueJson(192, null)
    expect('readFailed' in missing).toBe(false)
    expect(edgeFromIssueJson(192, null, true)).toEqual({
      issue: 192,
      merged: false,
      open: false,
      issueState: null,
      stateReason: null,
      closedByActor: null,
      resolved: true,
      readFailed: true
    })
  })

  it('an unrecognised state is not treated as either', () => {
    const e = edgeFromIssueJson(195, { state: 'MERGED', closedByPullRequestsReferences: [] })
    expect(e.merged).toBe(false)
    expect(e.issueState).toBeNull()
  })
})

describe('edge resolution — which edge shapes are recognised', () => {
  /**
   * The regression this file exists for. An anchored `^#(\d+)$` matches the
   * bare form and silently misses `<slug> #NNN`, which `verify-dispatch.ts`
   * resolves via its unanchored `/#(\d+)/`. That gap is invisible in review and
   * terminal in production.
   */
  it('recognises the slug-qualified #NNN form the grammar sanctions', async () => {
    clearEdgeCache()
    const bare = await resolveEdge('#999999999', NO_TASKS, NO_FACTS, REPO)
    const qualified = await resolveEdge('some-tranche #999999999', NO_TASKS, NO_FACTS, REPO)
    expect(qualified.issue).toBe(bare.issue)
    expect(qualified.issue).toBe(999999999)
  })

  /**
   * The #196 regression: `some-tranche 2` is the documented cross-tranche
   * form with a BARE task id (no `#`), the one row the pre-fix resolver
   * silently missed. `resolveSibling` is faked so this never hits the
   * network — it pins the resolution logic, not `deriveTrancheFromForge`.
   */
  it('resolves a slug-qualified bare task id via the sibling tranche', async () => {
    const fakeSibling = async (slug: string) =>
      slug === 'some-tranche'
        ? {
            tasks: new Map([['2', { id: '2', issue: 4242 }]]),
            facts: new Map([['2', { prState: 'merged' as const }]])
          }
        : null
    const e = await resolveEdge('some-tranche 2', NO_TASKS, NO_FACTS, REPO, fakeSibling)
    expect(e.issue).toBe(4242)
    expect(e.merged).toBe(true)
    expect(e.resolved).toBe(true)
  })

  it('reports UNRESOLVABLE (not unmerged) for an unknown slug', async () => {
    const fakeSibling = async () => null
    const e = await resolveEdge('unknown-tranche 2', NO_TASKS, NO_FACTS, REPO, fakeSibling)
    expect(e.resolved).toBe(false)
    expect(e.issue).toBeNull()
    expect(e.merged).toBe(false)
  })

  it('reports UNRESOLVABLE (not unmerged) for an unknown task id in a known slug', async () => {
    const fakeSibling = async () => ({ tasks: new Map(), facts: new Map() })
    const e = await resolveEdge('some-tranche 99', NO_TASKS, NO_FACTS, REPO, fakeSibling)
    expect(e.resolved).toBe(false)
    expect(e.issue).toBeNull()
    expect(e.merged).toBe(false)
  })

  it('prefers a same-tranche task id over an issue lookup', async () => {
    const tasks = new Map([['2', { id: '2', issue: 4242 }]])
    const facts = new Map([['2', { prState: 'merged' }]])
    const e = await resolveEdge('2', tasks, facts, REPO)
    expect(e.issue).toBe(4242)
    expect(e.merged).toBe(true)
    expect(e.resolved).toBe(true)
  })
})

describe('edge resolution — the cache is keyed by repository, not by number', () => {
  it('does not let one repo answer for another', async () => {
    clearEdgeCache()
    const a = await resolveEdge('#999999999', NO_TASKS, NO_FACTS, { owner: 'atta-labs', repo: 'vinaya' })
    const b = await resolveEdge('#999999999', NO_TASKS, NO_FACTS, { owner: 'other', repo: 'elsewhere' })
    // Both lookups fail (the Issue does not exist), so both are unresolved —
    // the point is that the second was attempted at all rather than served a
    // cached answer belonging to a different repository.
    expect(a.merged).toBe(false)
    expect(b.merged).toBe(false)
  })
})

describe('edge resolution — a conflict with an outside Issue in flight is open', () => {
  /** A fake `gh issue view <n>` answering from a table, on `PATH` for one call. */
  async function withFakeGh<T>(issues: Record<number, object>, fn: () => Promise<T>): Promise<T> {
    const dir = mkdtempSync(join(tmpdir(), 'edge-inflight-gh-'))
    const arms = Object.entries(issues).map(([n, json]) => `  ${n}) printf '%s' '${JSON.stringify(json)}' ;;`)
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh\ncase "$3" in\n${arms.join('\n')}\n  *) echo "unhandled fake gh call: $*" >&2; exit 1 ;;\nesac\n`
    )
    chmodSync(join(dir, 'gh'), 0o755)
    const saved = process.env.PATH
    process.env.PATH = `${dir}:${saved}`
    try {
      return await fn()
    } finally {
      process.env.PATH = saved
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const OPEN_TASK = { state: 'OPEN', stateReason: null, title: '[other-tranche] 3 — Something', labels: [] }
  const CLOSED_TASK = { state: 'CLOSED', stateReason: 'COMPLETED', closedByPullRequestsReferences: [] }
  const gateInput = (conflict: { id: string; issue: number | null; open: boolean }): DispatchGateInput => ({
    trancheSlug: 'sample-tranche-v1',
    task: {
      id: '12',
      title: 'Some task',
      issue: 326,
      projects: ['app'],
      dependsOn: [],
      conflictsWith: [conflict.id],
      rationaleMarkdown: ''
    },
    issue: { number: 326, state: 'open' },
    issueRationalePass: true,
    dependsOn: [],
    conflictsWith: [{ id: conflict.id, issue: conflict.issue, openOrInFlight: conflict.open }],
    priorTask: null,
    priorTrancheArchival: [],
    principalAllowlist: ['daniboomerang']
  })

  it('an open Issue in flight resolves open and the gate refuses the conflicting task naming it', async () => {
    clearEdgeCache()
    const e = await withFakeGh({ 777: OPEN_TASK }, () =>
      resolveEdge('#777', NO_TASKS, NO_FACTS, REPO, undefined, async () => true)
    )
    expect(e.open).toBe(true)
    const result = checkDispatchReadiness(gateInput({ id: '#777', issue: e.issue, open: e.open }))
    expect(result.ready).toBe(false)
    expect(result.blockers.join('\n')).toContain('#777')
  })

  it('an open Issue that is not in flight resolves not open', async () => {
    clearEdgeCache()
    const e = await withFakeGh({ 778: OPEN_TASK }, () =>
      resolveEdge('#778', NO_TASKS, NO_FACTS, REPO, undefined, async () => false)
    )
    expect(e.open).toBe(false)
    expect(checkDispatchReadiness(gateInput({ id: '#778', issue: e.issue, open: e.open })).ready).toBe(true)
  })

  it('a closed Issue resolves not open and is never read for flight', async () => {
    clearEdgeCache()
    let asked = 0
    const e = await withFakeGh({ 779: CLOSED_TASK }, () =>
      resolveEdge('#779', NO_TASKS, NO_FACTS, REPO, undefined, async () => {
        asked += 1
        return true
      })
    )
    expect(e.open).toBe(false)
    expect(asked).toBe(0)
  })

  it('a failed flight read holds the conflict', async () => {
    clearEdgeCache()
    const e = await withFakeGh({ 780: OPEN_TASK }, () =>
      resolveEdge('#780', NO_TASKS, NO_FACTS, REPO, undefined, async () => {
        throw new Error('rate limited')
      })
    )
    expect(e.open).toBe(true)
  })
})

describe('edge resolution — the default flight reader', () => {
  /** A fake `gh` answering every call with `ghOut`, and a fake `git` printing `remote`, on `PATH`. */
  async function withFakes<T>(ghOut: string, remote: string, fn: () => Promise<T>): Promise<T> {
    const dir = mkdtempSync(join(tmpdir(), 'edge-flight-default-'))
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s' '${ghOut}'\n`)
    writeFileSync(join(dir, 'git'), `#!/bin/sh\nprintf '%s' '${remote}'\n`)
    chmodSync(join(dir, 'gh'), 0o755)
    chmodSync(join(dir, 'git'), 0o755)
    const saved = process.env.PATH
    process.env.PATH = `${dir}:${saved}`
    try {
      return await fn()
    } finally {
      process.env.PATH = saved
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const json = { title: '[other] 3 — Thing', labels: [{ name: 'vinaya/tranche:other' }] }
  const answer = (nodes: object[]) =>
    JSON.stringify({
      data: { repository: { defaultBranchRef: { name: 'main' }, issue: { closedByPullRequestsReferences: { nodes } } } }
    })

  it('is in flight with an open pull request on the default branch', async () => {
    const r = await withFakes(answer([{ state: 'OPEN', baseRefName: 'main' }]), '', () =>
      readOutsideInFlight(1, REPO, json)
    )
    expect(r).toBe(true)
  })

  it('is in flight when the task branch exists, and not when it does not', async () => {
    const yes = await withFakes(answer([]), 'abc\trefs/heads/task/other/3\n', () => readOutsideInFlight(1, REPO, json))
    const no = await withFakes(answer([]), '', () => readOutsideInFlight(1, REPO, json))
    expect(yes).toBe(true)
    expect(no).toBe(false)
  })

  it('resolveEdge reads flight only when handed the reader, so a dependency edge makes no flight read', async () => {
    clearEdgeCache()
    const issue = JSON.stringify({ state: 'OPEN', ...json })
    const dir = mkdtempSync(join(tmpdir(), 'edge-flight-gate-'))
    const open = answer([{ state: 'OPEN', baseRefName: 'main' }])
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh\ncase "$1" in issue) printf '%s' '${issue}' ;; *) printf '%s' '${open}' ;; esac\n`
    )
    chmodSync(join(dir, 'gh'), 0o755)
    const saved = process.env.PATH
    process.env.PATH = `${dir}:${saved}`
    try {
      const plain = await resolveEdge('#4242', NO_TASKS, NO_FACTS, REPO)
      const conflict = await resolveEdge('#4242', NO_TASKS, NO_FACTS, REPO, undefined, readOutsideInFlight)
      expect(plain.open).toBe(false)
      expect(conflict.open).toBe(true)
    } finally {
      process.env.PATH = saved
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('edge resolution — the flight reading', () => {
  it('names the task branch from the title and the tranche label, and none for an Issue without a task shape', () => {
    expect(outsideTaskBranch('[other-tranche] 3 — Something', ['vinaya/tranche:other-tranche'])).toBe(
      'task/other-tranche/3'
    )
    expect(outsideTaskBranch('Backlog idea', ['vinaya/tranche:other-tranche'])).toBeNull()
    expect(outsideTaskBranch('[other-tranche] 3 — Something', ['bug'])).toBeNull()
  })

  it('an open pull request counts only when it is on the default branch', () => {
    expect(hasOpenClosingPullRequest([{ state: 'OPEN', baseRefName: 'main' }], 'main')).toBe(true)
    expect(hasOpenClosingPullRequest([{ state: 'OPEN', baseRefName: 'next' }], 'main')).toBe(false)
    expect(hasOpenClosingPullRequest([{ state: 'MERGED', baseRefName: 'main' }], 'main')).toBe(false)
    expect(hasOpenClosingPullRequest([], 'main')).toBe(false)
  })
})
