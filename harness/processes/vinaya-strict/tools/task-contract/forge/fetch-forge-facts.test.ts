import { beforeEach, describe, expect, it, mock } from 'bun:test'

/**
 * Regression coverage for two confirmed bugs in `fetchForgeFacts`'s batched
 * GraphQL query (`buildBatchQuery` / `extractRawFromResponse`):
 *
 * 1. Squash-merge closer fact loss: GitHub's `ClosedEvent.closer` can be a
 *    `Commit` (squash-merge whose message contains `Closes #N`, rather than
 *    native PR-auto-close linkage — this repo's own
 *    `<!-- VINAYA:CLOSES:START -->` convention produces exactly this shape).
 *    When that happens, the `... on PullRequest { ... }` inline fragment
 *    matches nothing and GraphQL returns `{}` — an empty object, not `null`
 *    — so `extractRawFromResponse` must not treat it as a valid PR.
 *
 * 2. Stale ClosedEvent after reopen: an issue closed once (e.g.
 *    manually, `closer: null`), reopened, then closed again by a real merged
 *    PR has two `ClosedEvent`s on its timeline. `timelineItems(first: 1, ...)`
 *    returned the stale first event; the fix queries `last: 1` instead. The
 *    mock below inspects the outgoing query text to decide whether to hand
 *    back the first or last fixture entry, so it genuinely fails if the
 *    query regresses to `first: 1` — mirroring the established pattern in
 *    `harness/processes/vinaya-strict/checks/standalone/verify-coherence.test.ts`.
 *
 * Mocks `@octokit/graphql` per-task by alias (`i_<issue>_issue` / `_ref` /
 * `_prs`), mirroring the shape `buildBatchQuery` emits.
 */

type PrFixture = {
  number: number
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  mergedAt: string | null
}

type TaskFixture = {
  issueState: 'OPEN' | 'CLOSED'
  stateReason: 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null
  closedAt: string | null
  assigneesCount: number
  labels: string[]
  /**
   * `'commit'` simulates a Commit-typed closer — the fragment yields `{}`.
   * A single value simulates one ClosedEvent (the common case). An array
   * simulates multiple ClosedEvents on the timeline (close → reopen → close
   * again) in chronological order, mirroring what `last: 1` picks from.
   */
  closer: PrFixture | 'commit' | null | Array<PrFixture | 'commit' | null>
  branchPr: PrFixture | null
  /** `ClosedEvent.actor.login` for the (last, per `usesLast`) timeline node. `undefined` → no `_issue` fixture sets it (defaults to no actor). */
  actor?: string | null | Array<string | null>
}

let fixtures: Record<string, TaskFixture> = {}
/** Given, the next request is answered by this instead of by the fixtures. */
let failNext: (() => unknown) | null = null

mock.module('@octokit/graphql', () => ({
  graphql: {
    defaults: () => async (query: string) => {
      if (failNext) {
        const answer = failNext
        failNext = null
        return answer()
      }
      // Inspect the outgoing query text — do not assume which end of the
      // timeline the caller asked for. This is what makes the test actually
      // exercise `buildBatchQuery`'s `first`/`last` choice: if the source
      // regresses to `timelineItems(first: 1, ...)`, `usesLast` goes false
      // and the mock hands back the FIRST fixture entry (the stale one),
      // which fails the reopen-regression test below. Mirrors the pattern in
      // `harness/processes/vinaya-strict/checks/standalone/verify-coherence.test.ts`.
      const usesLast = /timelineItems\(last:\s*1/.test(query)
      const repository: Record<string, unknown> = {}
      for (const [alias, fx] of Object.entries(fixtures)) {
        repository[`${alias}_issue`] = {
          state: fx.issueState,
          stateReason: fx.stateReason,
          closedAt: fx.closedAt,
          assignees: { totalCount: fx.assigneesCount },
          labels: { nodes: fx.labels.map((name) => ({ name })) },
          timelineItems: {
            nodes: [
              {
                closer: (() => {
                  const events = Array.isArray(fx.closer) ? fx.closer : [fx.closer]
                  const picked = usesLast ? events[events.length - 1] : events[0]
                  return picked === 'commit' ? {} : picked
                })(),
                actor: (() => {
                  const actors = Array.isArray(fx.actor) ? fx.actor : [fx.actor ?? null]
                  const picked = usesLast ? actors[actors.length - 1] : actors[0]
                  return picked ? { login: picked } : null
                })()
              }
            ]
          }
        }
        repository[`${alias}_ref`] = { name: `refs/heads/task/iter/${alias}` }
        repository[`${alias}_prs`] = { nodes: fx.branchPr ? [fx.branchPr] : [] }
      }
      return { repository }
    }
  }
}))

const { fetchForgeFacts } = await import('./fetch-forge-facts')

beforeEach(() => {
  fixtures = {}
  failNext = null
})

describe('fetchForgeFacts — says that no answer came only when none did', () => {
  const read = () =>
    fetchForgeFacts({
      owner: 'owner',
      repo: 'repo',
      tranche: 'iter',
      tasks: [{ id: '1', issue: 524 }],
      token: 'test-token'
    })
  const throwing = (err: Error) => () => {
    throw err
  }

  it('reports no answer came for a connection code on the cause, with no host name', async () => {
    const cause = Object.assign(new Error('reset'), { code: 'ECONNRESET' })
    failNext = throwing(Object.assign(new Error('read failed'), { status: 500, cause }))

    const snapshot = await read()

    expect(snapshot.unavailable).toBe(true)
    expect(snapshot.noResponse).toBe(true)
  })

  it('does not report that no answer came for a server error, a bad token or a repository out of sight', async () => {
    for (const answer of [
      throwing(Object.assign(new Error('502 Bad Gateway'), { status: 502 })),
      throwing(Object.assign(new Error('Bad credentials'), { status: 401 })),
      () => ({ repository: null })
    ]) {
      failNext = answer
      const snapshot = await read()
      expect(snapshot.unavailable).toBe(true)
      expect('noResponse' in snapshot).toBe(false)
    }
  })
})

describe('fetchForgeFacts — squash-merge closer fact loss', () => {
  it('resolves prState/mergedAt from the branch PR when the closer is a Commit, not a PullRequest', async () => {
    fixtures.i_100 = {
      issueState: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-07-01T00:00:00Z',
      assigneesCount: 1,
      labels: [],
      closer: 'commit',
      branchPr: {
        number: 525,
        url: 'https://github.com/owner/repo/pull/525',
        state: 'MERGED',
        reviewDecision: 'APPROVED',
        mergedAt: '2026-07-01T12:00:00Z'
      }
    }

    const snapshot = await fetchForgeFacts({
      owner: 'owner',
      repo: 'repo',
      tranche: 'iter',
      tasks: [{ id: '1', issue: 100 }],
      token: 'test-token'
    })

    const facts = snapshot.facts.get('1')
    expect(facts?.prState).toBe('merged')
    expect(facts?.mergedAt).toBe('2026-07-01T12:00:00Z')
  })

  it('resolves prState/mergedAt from a native PullRequest closer (regression guard)', async () => {
    fixtures.i_100 = {
      issueState: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-07-01T00:00:00Z',
      assigneesCount: 1,
      labels: [],
      closer: {
        number: 500,
        url: 'https://github.com/owner/repo/pull/500',
        state: 'MERGED',
        reviewDecision: 'APPROVED',
        mergedAt: '2026-06-30T09:00:00Z'
      },
      branchPr: null
    }

    const snapshot = await fetchForgeFacts({
      owner: 'owner',
      repo: 'repo',
      tranche: 'iter',
      tasks: [{ id: '1', issue: 100 }],
      token: 'test-token'
    })

    const facts = snapshot.facts.get('1')
    expect(facts?.prState).toBe('merged')
    expect(facts?.mergedAt).toBe('2026-06-30T09:00:00Z')
  })
})

describe('fetchForgeFacts — stale ClosedEvent after reopen (#524)', () => {
  it('resolves prState from the real closing PR, not a stale earlier ClosedEvent with a null closer', async () => {
    // Reproduces a real regression exactly: closed once manually (closer: null),
    // reopened, then closed again by a real merged PR. `first: 1` on
    // timelineItems used to return the stale first event (closer: null),
    // resolving prState to 'none' even though a PR really merged and closed
    // it. `last: 1` must return the second (real) event instead.
    fixtures.i_524 = {
      issueState: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-07-11T21:51:30Z',
      assigneesCount: 1,
      labels: [],
      closer: [
        null,
        {
          number: 530,
          url: 'https://github.com/owner/repo/pull/530',
          state: 'MERGED',
          reviewDecision: 'APPROVED',
          mergedAt: '2026-07-11T21:51:30Z'
        }
      ],
      branchPr: null
    }

    const snapshot = await fetchForgeFacts({
      owner: 'owner',
      repo: 'repo',
      tranche: 'iter',
      tasks: [{ id: '1', issue: 524 }],
      token: 'test-token'
    })

    const facts = snapshot.facts.get('1')
    expect(facts?.prState).toBe('merged')
    expect(facts?.mergedAt).toBe('2026-07-11T21:51:30Z')

    const prRef = snapshot.prRefs.get('1')
    expect(prRef?.number).toBe(530)
  })
})

describe('fetchForgeFacts — closedByActor (task vinaya-engine-v1 21, #99)', () => {
  it('resolves closedByActor from a manual close (closer null, actor populated) — reproduces attalabs#890', async () => {
    // Reproduces a real incident exactly: a real Issue was closed
    // directly (`gh issue close` / the web UI), no PR — `closer` is null but
    // `actor` records who performed the close.
    fixtures.i_890 = {
      issueState: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-08-16T00:00:00Z',
      assigneesCount: 0,
      labels: [],
      closer: null,
      branchPr: null,
      actor: 'daniboomerang'
    }

    const snapshot = await fetchForgeFacts({
      owner: 'atta-labs',
      repo: 'attalabs',
      tranche: 'iter',
      tasks: [{ id: '1', issue: 890 }],
      token: 'test-token'
    })

    const facts = snapshot.facts.get('1')
    expect(facts?.prState).toBe('none')
    expect(facts?.stateReason).toBe('completed')
    expect(facts?.closedByActor).toBe('daniboomerang')
  })

  it('is null when the issue has never been closed', async () => {
    fixtures.i_100 = {
      issueState: 'OPEN',
      stateReason: null,
      closedAt: null,
      assigneesCount: 1,
      labels: [],
      closer: null,
      branchPr: null,
      actor: null
    }

    const snapshot = await fetchForgeFacts({
      owner: 'owner',
      repo: 'repo',
      tranche: 'iter',
      tasks: [{ id: '1', issue: 100 }],
      token: 'test-token'
    })

    expect(snapshot.facts.get('1')?.closedByActor).toBeNull()
  })

  it('follows `last: 1` for actor too — a stale first close does not leak its actor after reopen+reclose', async () => {
    fixtures.i_524 = {
      issueState: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-08-16T00:00:00Z',
      assigneesCount: 1,
      labels: [],
      closer: [
        null,
        {
          number: 530,
          url: 'https://github.com/owner/repo/pull/530',
          state: 'MERGED',
          reviewDecision: 'APPROVED',
          mergedAt: '2026-08-16T00:00:00Z'
        }
      ],
      branchPr: null,
      actor: ['stale-actor', 'real-actor']
    }

    const snapshot = await fetchForgeFacts({
      owner: 'owner',
      repo: 'repo',
      tranche: 'iter',
      tasks: [{ id: '1', issue: 524 }],
      token: 'test-token'
    })

    expect(snapshot.facts.get('1')?.closedByActor).toBe('real-actor')
  })
})
