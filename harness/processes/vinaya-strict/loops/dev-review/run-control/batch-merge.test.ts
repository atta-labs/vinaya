import { describe, expect, test } from 'bun:test'
import { principalRulingMarker } from '@harness/workflow/tools/task-contract/ruling-ordinal'
import {
  decideMerge,
  defaultMergeStepDeps,
  describeMergeOutcome,
  inspectMerge,
  type MergeInput,
  type MergeReading,
  type MergeStepDeps,
  readMergeReading,
  rulingFollowsPublication,
  stepMerge
} from './batch-merge'

const repo = { owner: 'acme', repo: 'widgets' }
const HEAD = 'a'.repeat(40)
const MOVED = 'b'.repeat(40)
const BRANCH = 'task/plan/5'
const PRINCIPALS = ['daniboomerang']

function reading(overrides: Partial<MergeReading> = {}): MergeReading {
  return {
    number: 77,
    branch: BRANCH,
    author: 'daniboomerang',
    head: HEAD,
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    facts: { head: HEAD, ci: 'green', gate: 'green', codeReview: 'APPROVE', security: 'PASS' },
    unconsumedSendBack: false,
    rulingAfterPublication: false,
    ...overrides
  }
}

function input(overrides: Partial<MergeInput> = {}, readingOverrides: Partial<MergeReading> = {}): MergeInput {
  return {
    reading: reading(readingOverrides),
    publishedHead: HEAD,
    expectedBranch: BRANCH,
    factoryMode: true,
    isReleasePr: false,
    ...overrides
  }
}

function waitingReasons(decision: ReturnType<typeof decideMerge>): string[] {
  if (decision.kind !== 'waiting') throw new Error(`expected waiting, got ${decision.kind}`)
  return decision.reasons
}

describe('decideMerge', () => {
  test('a clean approved green head merges, naming the published head', () => {
    expect(decideMerge(input())).toEqual({ kind: 'merge', head: HEAD })
  })

  test('a head that moved after the run published is not merged', () => {
    const reasons = waitingReasons(decideMerge(input({}, { head: MOVED, facts: { ...reading().facts, head: MOVED } })))
    expect(reasons.join(' ')).toContain('published head')
  })

  test('an unknown mergeable state waits for the next tick', () => {
    expect(waitingReasons(decideMerge(input({}, { mergeable: 'UNKNOWN' }))).join(' ')).toContain('read again next tick')
    expect(waitingReasons(decideMerge(input({}, { mergeState: 'UNKNOWN' }))).join(' ')).toContain(
      'read again next tick'
    )
  })

  test('a conflicting, dirty or blocked state is not clean', () => {
    expect(decideMerge(input({}, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' })).kind).toBe('waiting')
    expect(decideMerge(input({}, { mergeState: 'BLOCKED' })).kind).toBe('waiting')
    expect(decideMerge(input({}, { mergeState: 'BEHIND' })).kind).toBe('waiting')
  })

  test('red or running checks and a gate that is not green block the merge', () => {
    expect(decideMerge(input({}, { facts: { ...reading().facts, ci: 'red' } })).kind).toBe('waiting')
    expect(decideMerge(input({}, { facts: { ...reading().facts, ci: 'running' } })).kind).toBe('waiting')
    expect(decideMerge(input({}, { facts: { ...reading().facts, gate: null } })).kind).toBe('waiting')
  })

  test('an approval that is not on this head is absent, so the merge waits', () => {
    // The fact reader reports null for a verdict that judged an older head.
    const stale = { ...reading().facts, codeReview: null }
    expect(waitingReasons(decideMerge(input({}, { facts: stale }))).join(' ')).toContain('code review')
    const staleSecurity = { ...reading().facts, security: null }
    expect(waitingReasons(decideMerge(input({}, { facts: staleSecurity }))).join(' ')).toContain('security review')
    expect(decideMerge(input({}, { facts: { ...reading().facts, codeReview: 'REQUEST CHANGES' } })).kind).toBe(
      'waiting'
    )
    expect(decideMerge(input({}, { facts: { ...reading().facts, security: 'FAIL' } })).kind).toBe('waiting')
  })

  test('a send-back or any newer Principal ruling blocks the merge', () => {
    expect(waitingReasons(decideMerge(input({}, { unconsumedSendBack: true }))).join(' ')).toContain('send-back')
    expect(waitingReasons(decideMerge(input({}, { rulingAfterPublication: true }))).join(' ')).toContain('ruling')
  })

  test('another branch is not the task’s pull request', () => {
    expect(decideMerge(input({}, { branch: 'task/plan/6' })).kind).toBe('waiting')
  })

  test('the release pull request is never merged, even when everything else is clean', () => {
    expect(decideMerge(input({ isReleasePr: true })).kind).toBe('never')
  })

  test('factory mode off shows a clean task as ready to merge and merges nothing', () => {
    expect(decideMerge(input({ factoryMode: false }))).toEqual({ kind: 'ready_to_merge', head: HEAD })
  })
})

describe('rulingFollowsPublication', () => {
  const approve = { body: `VERDICT: APPROVE\n\nJudged head: ${HEAD}`, author: 'daniboomerang' }
  const pass = { body: `VERDICT: PASS\n\nJudged head: ${HEAD}`, author: 'daniboomerang' }
  const ruling = (author: string | null) => ({ body: `${principalRulingMarker(77, 1, 'send-back')}\nredo it`, author })

  test('a ruling posted after both verdicts follows the publication', () => {
    expect(rulingFollowsPublication([approve, pass, ruling('daniboomerang')], PRINCIPALS)).toBe(true)
  })

  test('a ruling posted before the verdicts does not', () => {
    expect(rulingFollowsPublication([ruling('daniboomerang'), approve, pass], PRINCIPALS)).toBe(false)
  })

  test('a ruling from a non-Principal is ignored', () => {
    expect(rulingFollowsPublication([approve, pass, ruling('drive-by')], PRINCIPALS)).toBe(false)
  })
})

describe('stepMerge', () => {
  function fakeDeps(
    overrides: Partial<MergeStepDeps> = {},
    state: { merged: { pr: number; head: string }[]; writes: { action: string; target: string }[] } = {
      merged: [],
      writes: []
    }
  ) {
    const deps: MergeStepDeps = {
      repo,
      readFactoryMode: () => true,
      readPrincipals: () => PRINCIPALS,
      readReading: () => reading(),
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: async (pr, head) => {
        state.merged.push({ pr, head })
      },
      recordWrite: (write) => {
        state.writes.push(write)
      },
      ...overrides
    }
    return { deps, state }
  }

  test('green checks classify only the matching published head', () => {
    const { deps } = fakeDeps({ readPublishedHead: () => MOVED })
    const stale = inspectMerge(deps, 'plan', { id: '5' }, 77, false)
    expect(stale.kind).toBe('waiting')
    expect(stale).not.toHaveProperty('checksGreen')

    const blocked = fakeDeps({ readReading: () => reading({ mergeable: 'CONFLICTING' }) })
    expect(inspectMerge(blocked.deps, 'plan', { id: '5' }, 77, false)).toMatchObject({
      kind: 'waiting',
      checksGreen: true
    })
  })

  test('merges once naming the published head and records the forge write', async () => {
    const { deps, state } = fakeDeps()
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome).toEqual({ kind: 'merged', head: HEAD })
    expect(state.merged).toEqual([{ pr: 77, head: HEAD }])
    expect(state.writes).toEqual([{ action: 'pr merge', target: 'acme/widgets#77' }])
  })

  test('a head that moved on the remote after the read is never merged', async () => {
    const { deps, state } = fakeDeps({ readPublishedHead: () => MOVED })
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome.kind).toBe('waiting')
    expect(state.merged).toEqual([])
    expect(state.writes).toEqual([])
  })

  test('factory mode off shows ready to merge and writes nothing', async () => {
    const { deps, state } = fakeDeps({ readFactoryMode: () => false })
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome).toEqual({ kind: 'ready_to_merge', head: HEAD })
    expect(describeMergeOutcome(outcome)).toContain('ready to merge')
    expect(state.merged).toEqual([])
    expect(state.writes).toEqual([])
  })

  test('the release pull request is never merged', async () => {
    const { deps, state } = fakeDeps({
      isReleasePr: () => true,
      readReading: () => reading({ branch: 'changeset-release/main', author: 'release-bot' }),
      readPublishedHead: () => null
    })
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome.kind).toBe('never')
    expect(state.merged).toEqual([])
  })

  test('an unreadable pull request or remote waits instead of merging', async () => {
    const unreadable = fakeDeps({ readReading: () => null })
    expect((await stepMerge(unreadable.deps, 'plan', { id: '5' }, 77)).kind).toBe('waiting')
    const noRemote = fakeDeps({ readPublishedHead: () => null })
    expect((await stepMerge(noRemote.deps, 'plan', { id: '5' }, 77)).kind).toBe('waiting')
    expect(unreadable.state.merged).toEqual([])
    expect(noRemote.state.merged).toEqual([])
  })

  test('a merge the code host refuses is reported and not recorded as a write', async () => {
    const { deps, state } = fakeDeps({
      merge: async () => {
        throw new Error('head branch was modified')
      }
    })
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome).toEqual({ kind: 'refused', message: 'head branch was modified' })
    expect(state.writes).toEqual([])
  })
})

describe('factory mode source', () => {
  const b64 = (config: unknown) => Buffer.from(JSON.stringify(config), 'utf-8').toString('base64')

  test('is read from the default branch configuration only', () => {
    expect(defaultMergeStepDeps(repo, () => b64({ factoryMode: true })).readFactoryMode()).toBe(true)
  })

  test('a key set only in the working tree reads off: the default branch decides', () => {
    // The working tree's configuration is never read by the step; the trust anchor says nothing.
    expect(defaultMergeStepDeps(repo, () => b64({ principals: PRINCIPALS })).readFactoryMode()).toBe(false)
  })

  test('an unreadable default branch configuration reads off', () => {
    expect(
      defaultMergeStepDeps(repo, () => {
        throw new Error('forge down')
      }).readFactoryMode()
    ).toBe(false)
  })
})

describe('stepMerge record failure', () => {
  test('a merge that landed stays merged when recording the forge write throws', async () => {
    const merged: number[] = []
    const deps: MergeStepDeps = {
      repo,
      readFactoryMode: () => true,
      readPrincipals: () => PRINCIPALS,
      readReading: () => reading(),
      readPublishedHead: () => HEAD,
      isReleasePr: () => false,
      merge: async (pr) => {
        merged.push(pr)
      },
      recordWrite: () => {
        throw new Error('log unavailable')
      }
    }
    const outcome = await stepMerge(deps, 'plan', { id: '5' }, 77)
    expect(outcome).toEqual({ kind: 'merged', head: HEAD, recordError: 'log unavailable' })
    expect(merged).toEqual([77])
    expect(describeMergeOutcome(outcome)).toContain('not recorded')
  })
})

describe('readMergeReading from a pull request payload', () => {
  const check = (name: string) => ({
    __typename: 'CheckRun',
    name,
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    startedAt: '2026-01-01T00:00:00Z'
  })
  const comment = (body: string, login = 'daniboomerang') => ({ body, author: { login } })
  const payload = (over: Record<string, unknown> = {}, comments: unknown[] = []) =>
    JSON.stringify({
      number: 77,
      headRefName: BRANCH,
      headRefOid: HEAD,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      author: { login: 'daniboomerang' },
      statusCheckRollup: [check('unit')],
      comments,
      ...over
    })
  const verdicts = [
    comment(`VERDICT: APPROVE\n\nJudged head: ${HEAD}`),
    comment(`VERDICT: PASS\n\nJudged head: ${HEAD}`)
  ]
  const read = (raw: string) =>
    readMergeReading(
      repo,
      77,
      PRINCIPALS,
      () => raw,
      () => []
    )

  test('maps head, branch, author, mergeable state and verdicts from the payload', () => {
    const result = read(payload({}, verdicts))
    expect(result).toMatchObject({
      number: 77,
      branch: BRANCH,
      author: 'daniboomerang',
      head: HEAD,
      mergeable: 'MERGEABLE',
      mergeState: 'CLEAN',
      unconsumedSendBack: false,
      rulingAfterPublication: false
    })
    expect(result?.facts).toMatchObject({ codeReview: 'APPROVE', security: 'PASS' })
  })

  test('a verdict on an older head is not an approval of this head', () => {
    const stale = [
      comment(`VERDICT: APPROVE\n\nJudged head: ${MOVED}`),
      comment(`VERDICT: PASS\n\nJudged head: ${MOVED}`)
    ]
    expect(read(payload({}, stale))?.facts).toMatchObject({ codeReview: null, security: null })
  })

  test('a send-back ruling after the verdicts is unconsumed and follows the publication', () => {
    const sendBack = comment(`${principalRulingMarker(77, 1, 'send-back')}\nredo it`)
    const result = read(payload({}, [...verdicts, sendBack]))
    expect(result?.unconsumedSendBack).toBe(true)
    expect(result?.rulingAfterPublication).toBe(true)
  })

  test('an absent mergeable word reads unknown and an unparseable payload reads null', () => {
    const result = read(payload({ mergeable: undefined, mergeStateStatus: undefined }, verdicts))
    expect(result).toMatchObject({ mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' })
    expect(read('not json')).toBeNull()
  })
})

describe('default release pull request check', () => {
  const b64 = (config: unknown) => Buffer.from(JSON.stringify(config), 'utf-8').toString('base64')
  const deps = defaultMergeStepDeps(repo, () => b64({ releaseActor: 'release-owner' }))

  test('needs the release branch and the configured release actor', () => {
    expect(deps.isReleasePr('changeset-release/main', 'release-owner')).toBe(true)
    expect(deps.isReleasePr('changeset-release/main', 'someone-else')).toBe(false)
    expect(deps.isReleasePr(BRANCH, 'release-owner')).toBe(false)
  })
})
