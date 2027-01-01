import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { conflictRepairFailure } from './v2-actions'
import { evaluateTestPlanGate } from '@harness/workflow/checks/test-plan-gate'
import { withLiveRecord } from '@harness/workflow/tools/task-contract/live-record'
import {
  AGENTS,
  confident,
  PR,
  records,
  TASK,
  runV2,
  type Scenario,
  type World,
  setUpWorld,
  tearDownWorld
} from './v2-world'

// Version 2 of the developer-review Flow, end to end on the shared world:
// conflict and red-CI re-entry, carried approvals, and the live check on a carried head.

beforeAll(setUpWorld)
afterAll(tearDownWorld)

// A published pull request that falls into conflict with the default branch, re-entered by a fresh run: the
// Developer's conflict turn comes first, and no reviewer judges the repair until the controller proves the merge.
const conflictReentry = (developer: Scenario['developer'], extra: Scenario = {}): Scenario => ({
  attachAtRound: 1,
  setUp: (world) => {
    world.commit(true)
    world.moveMain()
  },
  developer,
  ...extra
})

const proofOutcomes = (observed: Awaited<ReturnType<typeof runV2>>) =>
  records(observed, 'prove-conflict-repair')
    .filter((record) => record.proof !== 'not-owed')
    .map((record) => (record.decision?.type === 'conflict_repair_proven' ? 'proven' : String(record.failure)))

for (const agent of AGENTS) {
  describe(`a conflict re-entry (${agent})`, () => {
    test('the first Developer turn is the conflict turn, with the paths and the fetched tip, before any check or reviewer', async () => {
      let tip = ''
      let merged = ''
      const observed = await runV2(
        agent,
        conflictReentry((attempt, world) =>
          attempt === 1
            ? {
                output: confident(90),
                act: () => {
                  tip = world.mainTip()
                  merged = world.mergeMain(true)
                }
              }
            : undefined
        )
      )
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      const [first] = observed.prompts.developer
      expect(first).toContain('- sample.ts')
      expect(first).toContain(`git merge --no-commit ${tip}`)
      // A fresh run's conflict turn starts the session, so it carries the brief as well.
      expect(first).toContain('# Frozen brief')
      expect(observed.world.gateRunsAtDeveloper).toEqual([0])
      const [reconciled] = records(observed, 'reconcile-external-state')
      expect(reconciled?.sendBack).toMatchObject({ kind: 'conflict', files: ['sample.ts'], mainTip: tip })
      expect(proofOutcomes(observed)).toEqual(['proven'])
      // The reviewers judged the proven merge, on the same pull request.
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.prompts['code-reviewer'][0]).toContain(merged)
      expect(observed.world.prsOpened).toBe(0)
      expect(observed.world.verdictHeads).toEqual([merged])
    })

    test('a single-parent commit is sent back unproven and never reaches a reviewer', async () => {
      let wording = ''
      const observed = await runV2(
        agent,
        conflictReentry((attempt, world) => ({
          output: confident(90),
          act: () => {
            if (attempt === 1) wording = world.commit(true)
            else world.mergeMain(true)
          }
        }))
      )
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(proofOutcomes(observed)).toEqual(['main-tip-missing', 'proven'])
      expect(observed.prompts.developer[1]).toContain("does not contain the default branch's tip")
      expect(observed.prompts.developer[1]).toContain('- sample.ts')
      expect(observed.spawns['code-reviewer']).toBe(1)
      for (const prompt of [...observed.prompts['code-reviewer'], ...observed.prompts['security-reviewer']])
        expect(prompt).not.toContain(wording)
      expect(observed.world.gateRunsAtDeveloper).toEqual([0, 0])
    })

    test('a merge of main followed by one more commit reaches the reviewers on the first proof', async () => {
      const observed = await runV2(
        agent,
        conflictReentry((attempt, world) => ({
          output: confident(90),
          act: () => {
            if (attempt === 1) {
              world.mergeMain(true)
              world.commit(true)
            }
          }
        }))
      )
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(proofOutcomes(observed)).toEqual(['proven'])
      expect(observed.spawns['code-reviewer']).toBe(1)
    })

    test('an unchanged head is sent back, and the same unproven repair twice pauses with no reviewer run', async () => {
      const observed = await runV2(
        agent,
        conflictReentry(() => ({ output: confident(90) }))
      )
      expect(observed.outcome).toBe('pause:repeat_failure')
      expect(proofOutcomes(observed)).toEqual(['unchanged-head', 'unchanged-head'])
      expect(observed.spawns.developer).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      expect(observed.gateRuns).toBe(0)
      expect(observed.published).toEqual([])
    })

    test('a mergeability other than MERGEABLE holds the proven merge back from the reviewers', async () => {
      let merged = ''
      const observed = await runV2(
        agent,
        conflictReentry(
          (attempt, world) => ({
            output: confident(90),
            act: () => {
              if (attempt === 1) merged = world.mergeMain(true)
            }
          }),
          { mergeable: (fromGit, world) => (merged !== '' && world.remote === merged ? 'UNKNOWN' : fromGit) }
        )
      )
      expect(proofOutcomes(observed)[0]).toBe('not-mergeable')
      expect(observed.prompts.developer[1]).toContain('mergeability is CONFLICTING, not MERGEABLE')
      expect(observed.outcome).toBe('pause:repeat_failure')
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.published).toEqual([])
    })

    test('a failed open-pull-request lookup during the proof fails closed: unproven, no reviewer', async () => {
      let merged = ''
      const observed = await runV2(
        agent,
        conflictReentry(
          (attempt, world) => ({
            output: confident(90),
            act: () => {
              if (attempt === 1) merged = world.mergeMain(true)
            }
          }),
          { pullRequestLookupFails: () => merged !== '' }
        )
      )
      expect(proofOutcomes(observed)[0]).toBe('pr-unreadable')
      expect(proofOutcomes(observed)).not.toContain('proven')
      expect(observed.prompts.developer[1]).toContain('could not be read, so its mergeability is unknown')
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      expect(observed.published).toEqual([])
    })

    test('main moving while the reviewers run lets both finish; the conflict is handled after their verdicts', async () => {
      let merged = ''
      const observed = await runV2(agent, {
        attachAtRound: 1,
        setUp: (world) => void world.commit(true),
        reviewer: (role, attempt, world) => {
          if (role === 'code-reviewer' && attempt === 1) world.moveMain()
          return 'approve'
        },
        developer: (attempt, world) =>
          attempt === 1
            ? {
                output: confident(90),
                act: () => {
                  merged = world.mergeMain(true)
                }
              }
            : undefined
      })
      expect(observed.outcome).toBe('completed')
      // One launch per reviewer per round: the first round's reviewers were neither cancelled nor replaced.
      expect(observed.spawns['code-reviewer']).toBe(2)
      expect(observed.spawns['security-reviewer']).toBe(2)
      expect(observed.spawns.developer).toBe(1)
      const nodes = observed.steps.map((step) => step.node)
      const conflictAt = observed.steps.findIndex(
        (step) => step.node === 'check-publish-mergeability' && step.exitCode === 1
      )
      expect(conflictAt).toBeGreaterThan(nodes.indexOf('validate-reviewer-outputs'))
      expect(proofOutcomes(observed)).toEqual(['proven'])
      expect(observed.world.verdictHeads.at(-1)).toBe(merged)
    })
  })
}

const mergeOnce: Scenario['developer'] = (attempt, world) =>
  attempt === 1
    ? {
        output: confident(90),
        act: () => {
          world.mergeMain(true)
        }
      }
    : undefined

for (const agent of AGENTS) {
  describe(`conflict state survives a checkpoint restart (${agent})`, () => {
    test('a restart after the conflict is recorded runs one conflict turn, not two and not none', async () => {
      const observed = await runV2(
        agent,
        conflictReentry(mergeOnce, { restartAfter: { step: 'reconcile-external-state', beforeResume: () => {} } })
      )
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.prompts.developer[0]).toContain('- sample.ts')
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.published).toHaveLength(1)
    })

    test('a restart after the merge is proven keeps the proof: no second conflict turn, review or verdict post', async () => {
      const observed = await runV2(
        agent,
        conflictReentry(mergeOnce, { restartAfter: { step: 'prove-conflict-repair', beforeResume: () => {} } })
      )
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(proofOutcomes(observed)).toEqual(['proven'])
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(observed.published).toHaveLength(1)
    })
  })
}

// A published pull request whose CI turned red once every run on its head completed, re-entered by a fresh run: the
// reconcile step records the failing checks, and the Developer's first turn answers them before any check or reviewer.
const ciRedReentry = (extra: Scenario = {}): Scenario => ({
  attachAtRound: 1,
  setUp: (world) => void world.commit(true),
  settledCi: 'red',
  failingRuns: [
    { name: 'evidence-fresh', id: 601 },
    { name: 'test-cli (1)', id: 602 }
  ],
  jobExcerpts: { 601: 'Evidence is stale for the head', 602: '(fail) watch > reads red' },
  ...extra
})

for (const agent of AGENTS) {
  describe(`a red CI re-entry (${agent})`, () => {
    test('the first Developer turn names each failing check, before any check or reviewer', async () => {
      const observed = await runV2(agent, ciRedReentry())
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      const [first] = observed.prompts.developer
      expect(first).toContain(`CI turned red on pull request #${PR}`)
      expect(first).toContain('evidence-fresh (run 601)')
      expect(first).toContain('test-cli (1) (run 602)')
      expect(first).toContain('(fail) watch > reads red')
      // A fresh run's red turn starts the session, so it carries the brief as well.
      expect(first).toContain('# Frozen brief')
      expect(observed.world.gateRunsAtDeveloper).toEqual([0])
      const [reconciled] = records(observed, 'reconcile-external-state')
      expect(reconciled?.sendBack).toMatchObject({ kind: 'ci-red' })
      expect(reconciled?.failingChecks).toEqual(['evidence-fresh (run 601)', 'test-cli (1) (run 602)'])
      // The fix is reviewed and published on the same pull request.
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.world.prsOpened).toBe(0)
      expect(observed.published).toHaveLength(1)
    })

    test('a restart after the red is recorded runs one red turn, not two and not none', async () => {
      const observed = await runV2(
        agent,
        ciRedReentry({ restartAfter: { step: 'reconcile-external-state', beforeResume: () => {} } })
      )
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.prompts.developer[0]).toContain('evidence-fresh (run 601)')
      expect(observed.published).toHaveLength(1)
    })
  })
}

// The same re-entry when the one failed job only had no answer from the code host.
const silentReentry = (extra: Scenario = {}) => {
  const host = { clock: 0, asked: 0 }
  const scenario = ciRedReentry({
    // The published run saved its pull request's title and body.
    setUp: (world) => {
      world.commit(true)
      world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
    },
    failingRuns: [{ name: 'vinaya checks', id: 601, workflowRunId: 42 }],
    failedWorkflowRunIds: () => [42],
    silentJob: () => true,
    ci: () => (host.asked > 0 ? 'green' : 'red'),
    rerun: () => {
      host.asked += 1
    },
    ciPolls: 8,
    onPoll: () => {
      host.clock += 30_000
    },
    v2: () => ({ wallNow: () => host.clock }),
    ...extra
  })
  return scenario
}

for (const agent of AGENTS) {
  describe(`a run that starts again on a silent red (${agent})`, () => {
    test('no Developer turn is sent, and the required-CI wait asks for the rerun', async () => {
      const observed = await runV2(
        agent,
        silentReentry({ readyTests: { mode: 'ci', workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' } })
      )
      expect(observed.outcome).toBe('completed')
      const [reconciled] = records(observed, 'reconcile-external-state')
      expect(reconciled).toMatchObject({ number: PR })
      expect(reconciled?.sendBack).toBeUndefined()
      expect(observed.spawns.developer).toBe(0)
      expect(observed.world.reruns).toEqual([42])
    })

    test('with no required check configured the Developer is sent as today', async () => {
      const observed = await runV2(agent, silentReentry())
      const [reconciled] = records(observed, 'reconcile-external-state')
      expect(reconciled?.sendBack).toMatchObject({ kind: 'ci-red' })
      expect(observed.spawns.developer).toBe(1)
    })
  })
}

test('an open pull request whose CI is not red attaches at the local checks, as before', async () => {
  const observed = await runV2('claude', ciRedReentry({ settledCi: 'pending' }))
  expect(observed.outcome).toBe('completed')
  const [reconciled] = records(observed, 'reconcile-external-state')
  // The step records the open pull request alone, with no send-back.
  expect(reconciled).toMatchObject({ number: PR })
  expect(reconciled?.sendBack).toBeUndefined()
  expect(observed.spawns.developer ?? 0).toBe(0)
})

// The proof's local half on real git histories: each way a repair can fall short, and the merges that hold.
describe('conflictRepairFailure on real git histories', () => {
  const setUpRepo = () => {
    const dir = fixtureDir('conflict-proof-')
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
    const tryGit = (...args: string[]) => {
      try {
        git(...args)
      } catch {}
    }
    const write = (content: string) => writeFileSync(join(dir, 'a.ts'), content)
    git('init', '-q', '-b', 'main')
    write('base\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
    git('checkout', '-q', '-b', 'task')
    write('task\n')
    git('commit', '-q', '-am', 'task')
    const before = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    write('main\n')
    git('commit', '-q', '-am', 'main')
    const tip = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'task')
    return { dir, git, tryGit, write, before, tip }
  }
  type Repo = ReturnType<typeof setUpRepo>
  const resolveMerge = (repo: Repo, target: string) => {
    repo.tryGit('merge', '--no-commit', '--no-ff', target)
    repo.write('resolved\n')
    repo.git('add', 'a.ts')
    repo.git('commit', '-q', '--no-edit')
    return repo.git('rev-parse', 'HEAD')
  }
  const moveMain = (repo: Repo, file: string, content: string) => {
    repo.git('checkout', '-q', 'main')
    writeFileSync(join(repo.dir, file), content)
    repo.git('add', file)
    repo.git('commit', '-q', '-m', `main ${content.trim()}`)
    const moved = repo.git('rev-parse', 'HEAD')
    repo.git('checkout', '-q', 'task')
    return moved
  }
  const proof = (repo: Repo, head: string, overrides: { remote?: string; freshTip?: string } = {}) =>
    conflictRepairFailure({
      worktreePath: repo.dir,
      head,
      remote: overrides.remote ?? head,
      headBefore: repo.before,
      mainTip: repo.tip,
      freshTip: overrides.freshTip ?? repo.tip
    })

  test('a resolved merge of the fetched tip that merges cleanly with main is proven', () => {
    const repo = setUpRepo()
    expect(proof(repo, resolveMerge(repo, repo.tip))).toBeNull()
  })

  test('an unchanged head, and a merge not on the remote, are not proven', () => {
    const repo = setUpRepo()
    expect(proof(repo, repo.before)?.code).toBe('unchanged-head')
    expect(proof(repo, resolveMerge(repo, repo.tip), { remote: repo.before })?.code).toBe('unpublished')
  })

  test('a single-parent commit that does not contain the tip is not proven', () => {
    const repo = setUpRepo()
    repo.write('reworded\n')
    repo.git('commit', '-q', '-am', 'reword')
    expect(proof(repo, repo.git('rev-parse', 'HEAD'))?.code).toBe('main-tip-missing')
  })

  test('a resolved merge of the tip followed by one more commit is proven', () => {
    const repo = setUpRepo()
    resolveMerge(repo, repo.tip)
    repo.write('fixed\n')
    repo.git('commit', '-q', '-am', 'fix on top')
    expect(proof(repo, repo.git('rev-parse', 'HEAD'))).toBeNull()
  })

  test('a merge whose parents leave out the fetched main tip is not proven', () => {
    const repo = setUpRepo()
    repo.git('checkout', '-q', '-b', 'side', repo.before)
    repo.write('side\n')
    repo.git('commit', '-q', '-am', 'side')
    const side = repo.git('rev-parse', 'HEAD')
    repo.git('checkout', '-q', 'task')
    expect(proof(repo, resolveMerge(repo, side))?.code).toBe('main-tip-missing')
  })

  test('unresolved index entries are not proven, naming the files', () => {
    const repo = setUpRepo()
    const head = resolveMerge(repo, repo.tip)
    const again = moveMain(repo, 'a.ts', 'main again\n')
    repo.tryGit('merge', '--no-commit', '--no-ff', again)
    const failure = proof(repo, head)
    expect(failure?.code).toBe('unresolved-index')
    expect(failure?.files).toEqual(['a.ts'])
  })

  test('a merge that conflicts with main fetched again is not proven, naming the files', () => {
    const repo = setUpRepo()
    const head = resolveMerge(repo, repo.tip)
    const fresh = moveMain(repo, 'a.ts', 'main again\n')
    const failure = proof(repo, head, { freshTip: fresh })
    expect(failure?.code).toBe('not-clean')
    expect(failure?.files).toEqual(['a.ts'])
  })

  test('a merge of a later main commit that contains the fetched tip is proven', () => {
    const repo = setUpRepo()
    const later = moveMain(repo, 'b.ts', 'more\n')
    expect(proof(repo, resolveMerge(repo, later), { freshTip: later })).toBeNull()
  })
})

// The approvals a proven repair started from, on real git: one assertion both sides extend at the same place (each
// adds a `.replace(...)` after `.trim()`), so the merge conflicts. Keeping both lines leaves the pull request's own
// patch unchanged and the approvals carry; changing its own line gets an interdiff review against them.
const ASSERTION = 'assert.test.ts'

const assertion = (...calls: string[]) =>
  ['expect(', '  value', '    .trim()', ...calls.map((call) => `    ${call}`), ')', ''].join('\n')

const OWN_CALL = '.replace(/a/, "b")'

const MAIN_CALL = '.replace(/x/, "y")'

const KEPT_BOTH = assertion(MAIN_CALL, OWN_CALL)

const CHANGED_OWN = assertion(MAIN_CALL, '.replace(/a/, "c")')

const MAIN_ONLY = { 'main-only.ts': 'export const fromMain = true\n' }

/** The default branch holds the assertion, the task branch has it too, then extends it with its own call. */
const branchWithOwnCall = (world: Parameters<NonNullable<Scenario['setUp']>>[0]) => {
  world.moveMainWith({ [ASSERTION]: assertion() })
  world.git('merge', '-q', '--ff-only', world.mainTip())
  return world.commitFiles({ [ASSERTION]: assertion(OWN_CALL) }, true)
}

/** A published, approved pull request whose assertion main extended too: the re-entry's first turn merges main. */
const approvedThenConflicting = (
  resolution: string,
  extra: Scenario = {},
  approvals: { rulingOrdinal?: number; rulingPostedAfter?: { newest: number; scope: number } } = {}
) => {
  let posted: { reviewer: string; security: string } | null = null
  const merged: string[] = []
  const scenario: Scenario = {
    attachAtRound: 1,
    setUp: async (world) => {
      branchWithOwnCall(world)
      posted = await world.approvalsOfHead(approvals)
      // A ruling posted after the approvals were cast: the newest ordinal moves; the scope ordinal only for a scope ruling.
      if (approvals.rulingPostedAfter) {
        world.rulingOrdinal = approvals.rulingPostedAfter.newest
        world.scopeRulingOrdinal = approvals.rulingPostedAfter.scope
      }
      world.moveMainWith({ [ASSERTION]: assertion(MAIN_CALL), ...MAIN_ONLY })
    },
    postedVerdicts: () => posted,
    developer: (attempt, world) =>
      attempt === 1
        ? { output: confident(90), act: () => void merged.push(world.mergeMainWith({ [ASSERTION]: resolution }, true)) }
        : undefined,
    ...extra
  }
  return { scenario, merged, posted: () => posted }
}

const carries = (observed: Awaited<ReturnType<typeof runV2>>) =>
  records(observed, 'prove-conflict-repair')
    .filter((record) => record.carry !== undefined)
    .map((record) => record.carry.kind as string)

for (const agent of AGENTS) {
  describe(`approvals across a proven conflict repair (${agent})`, () => {
    test('an unchanged own patch carries both approvals: no reviewer, scan or local check; live check, ready tests and CI', async () => {
      const { scenario, merged } = approvedThenConflicting(KEPT_BOTH)
      const observed = await runV2(agent, scenario)
      const head = merged[0] as string
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.spawns.developer).toBe(1)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      const nodes = observed.steps.map((step) => step.node)
      for (const skipped of ['run-mechanical-gates', 'run-security-scan', 'dispatch-reviewers'])
        expect(nodes).not.toContain(skipped)
      expect(observed.gateRuns).toBe(0)
      // The ready push and CI ran on the merge itself, and nothing was posted again or relabeled.
      expect(observed.world.readyRuns).toHaveLength(1)
      expect(records(observed, 'ready-push')[0]).toMatchObject({ outcome: 'passed', head })
      expect(observed.world.evidenceWrites).toEqual([{ pr: PR, head }])
      expect(observed.world.ciReads).toBe(1)
      expect(observed.published).toEqual([])
      // The review round did not move: the ready push is recorded in the round the approvals were cast in.
      const ready = observed.rawEvents.filter((event) => event.event === 'ready_push')
      expect(ready.map((event) => [event.round, event.head])).toEqual([[1, head]])
      expect(observed.rawEvents.filter((event) => event.event === 'round_started')).toEqual([])
    })

    test('a changed own patch is reviewed by its interdiff against the approvals, by both reviewers', async () => {
      const staged: Record<string, { diff: string; prior: string }> = {}
      const { scenario, merged } = approvedThenConflicting(CHANGED_OWN, {
        reviewer: (role, _attempt, _world, prompt) => {
          const diff = /staged diff file \(([^)]+)\)/.exec(prompt)?.[1]
          const prior = /staged prior-findings file \(([^)]+)\)/.exec(prompt)?.[1]
          staged[role] = {
            diff: diff ? readFileSync(diff, 'utf8') : '',
            prior: prior ? readFileSync(prior, 'utf8') : ''
          }
          return 'approve'
        }
      })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['interdiff'])
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      for (const role of ['code-reviewer', 'security-reviewer']) {
        const { diff, prior } = staged[role] ?? { diff: '', prior: '' }
        expect(diff).toContain('-+    .replace(/a/, "b")')
        expect(diff).toContain('++    .replace(/a/, "c")')
        // Main-only work never appears as a change to review.
        expect(diff).not.toContain('main-only.ts')
        expect(diff).not.toContain(MAIN_CALL)
        expect(prior).toContain('VERDICT: APPROVE')
        expect(prior).toContain('VERDICT: PASS')
      }
      for (const prompt of [...observed.prompts['code-reviewer'], ...observed.prompts['security-reviewer']])
        expect(prompt).toContain('This round reviews a conflict repair')
      expect(observed.world.verdictHeads).toEqual(merged)
    })

    test('a moved review input refuses the carry: the merge gets a whole review', async () => {
      // Approvals cast against an older ruling ordinal than the pull request holds now.
      const { scenario } = approvedThenConflicting(KEPT_BOTH, {}, { rulingOrdinal: 5 })
      const observed = await runV2(agent, scenario)
      expect(carries(observed)).toEqual(['none'])
      expect(records(observed, 'prove-conflict-repair').find((r) => r.carry)?.carry.reason).toContain('rulingOrdinal')
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })

    test('an operational ruling posted after the approvals keeps them: the carry stands, with no new review', async () => {
      const { scenario } = approvedThenConflicting(KEPT_BOTH, {}, { rulingPostedAfter: { newest: 1, scope: 0 } })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
    })

    test('a scope ruling posted after the approvals voids them: the merge gets a whole review', async () => {
      const { scenario } = approvedThenConflicting(KEPT_BOTH, {}, { rulingPostedAfter: { newest: 1, scope: 1 } })
      const observed = await runV2(agent, scenario)
      expect(carries(observed)).toEqual(['none'])
      expect(records(observed, 'prove-conflict-repair').find((r) => r.carry)?.carry.reason).toContain('rulingOrdinal')
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
    })

    test('within one run, a conflict read after CI carries the approvals held for the first opening', async () => {
      const merged: string[] = []
      let judged = ''
      const observed = await runV2(agent, {
        setUp: (world) => {
          world.moveMainWith({ [ASSERTION]: assertion() })
          world.git('merge', '-q', '--ff-only', world.mainTip())
        },
        reviewer: (role, attempt, world) => {
          if (role === 'code-reviewer' && attempt === 1)
            world.moveMainWith({ [ASSERTION]: assertion(MAIN_CALL), ...MAIN_ONLY })
          return 'approve'
        },
        developer: (attempt, world) =>
          attempt === 1
            ? {
                output: confident(90),
                act: () => {
                  judged = world.commitFiles({ [ASSERTION]: assertion(OWN_CALL) }, true)
                  world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
                  world.remoteAfterTurn.push(world.remote)
                }
              }
            : attempt === 2
              ? {
                  output: confident(90),
                  act: () => void merged.push(world.mergeMainWith({ [ASSERTION]: KEPT_BOTH }, true))
                }
              : undefined
      })
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.spawns.developer).toBe(2)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      // The verdicts were posted once, for the head they judged; the merge got its own ready push, Evidence and CI.
      expect(observed.world.verdictHeads).toEqual([judged])
      expect(observed.world.readyRuns).toHaveLength(2)
      expect(observed.world.evidenceWrites.map((write) => write.head)).toEqual([judged, ...merged])
      expect(observed.world.ciReads).toBe(2)
    })
  })

  describe(`the approval decision survives a checkpoint restart (${agent})`, () => {
    test('a restart after a carrying proof: no reviewer, no verdict post, one ready push on the merge', async () => {
      const { scenario, merged } = approvedThenConflicting(KEPT_BOTH, {
        restartAfter: { step: 'prove-conflict-repair', beforeResume: () => {} }
      })
      const observed = await runV2(agent, scenario)
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.published).toEqual([])
      expect(observed.world.readyRuns).toHaveLength(1)
      expect(observed.world.evidenceWrites).toEqual(merged.map((head) => ({ pr: PR, head })))
    })

    test('a restart after the carried ready push: no second ready push, no stale-head test, no post', async () => {
      const { scenario, merged } = approvedThenConflicting(KEPT_BOTH, {
        restartAfter: { step: 'ready-push', beforeResume: () => {} }
      })
      const observed = await runV2(agent, scenario)
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.world.readyRuns).toHaveLength(1)
      expect(records(observed, 'ready-push').map((record) => record.head)).toEqual(merged)
      expect(observed.published).toEqual([])
    })

    test('a restart after an interdiff decision reviews the interdiff once', async () => {
      const { scenario } = approvedThenConflicting(CHANGED_OWN, {
        restartAfter: { step: 'prove-conflict-repair', beforeResume: () => {} }
      })
      const observed = await runV2(agent, scenario)
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      for (const prompt of observed.prompts['code-reviewer'])
        expect(prompt).toContain('This round reviews a conflict repair')
      expect(observed.published).toHaveLength(1)
    })
  })
}

// A round both reviewers approved can end at a refused ready push before any pull request exists: the next turn
// leaves the candidate as it was, the approved pair carries to it, and the publication that opens the pull request
// posts each carried verdict the pull request does not hold, addressed to the head it judged.
describe('carried approvals the pull request does not hold', () => {
  const refusedThenCarried = (extra: Scenario = {}): Scenario => ({
    failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
    // The turn after the refusal leaves the approved candidate as it was.
    developer: (attempt) => (attempt === 2 ? { output: confident(90), act: () => {} } : undefined),
    ...extra
  })
  const postsOf = (observed: Awaited<ReturnType<typeof runV2>>) =>
    observed.world.carriedPosts.map((post) => [post.seat, post.head])

  test('a carried pair the pull request does not hold is posted once, each seat addressed to the head it judged', async () => {
    const observed = await runV2('claude', refusedThenCarried())
    expect(observed.outcome).toBe('completed')
    expect(carries(observed)).toEqual(['carry'])
    const [refused, passed] = records(observed, 'ready-push')
    const head = passed?.head as string
    expect(postsOf(observed)).toEqual([
      ['reviewer', head],
      ['security', head]
    ])
    // Each comment is the body its approval was cast with, never re-rendered for another head.
    expect(observed.world.carriedPosts[0]?.body).toBe(refused?.sendBack.baseline?.reviewer)
    expect(observed.world.carriedPosts[1]?.body).toBe(refused?.sendBack.baseline?.security)
    for (const post of observed.world.carriedPosts) expect(post.body).toContain(`Judged head: ${head}`)
    // No round's own verdict publication ran for the carried pair.
    expect(observed.published).toEqual([])
  })

  test('a carried pair the pull request already holds posts nothing', async () => {
    const { scenario } = approvedThenConflicting(KEPT_BOTH)
    const observed = await runV2('claude', scenario)
    expect(observed.outcome).toBe('completed')
    expect(carries(observed)).toEqual(['carry'])
    expect(observed.world.carriedPosts).toEqual([])
  })

  test('a carried pair held on one seat posts only the other seat', async () => {
    let cast: { reviewer: string; security: string } | null = null
    const observed = await runV2(
      'claude',
      refusedThenCarried({
        // The approvals already posted are those of the candidate the second turn leaves as it was.
        developer: (attempt, world) =>
          attempt === 2
            ? { output: confident(90), act: () => void world.approvalsOfHead().then((pair) => (cast = pair)) }
            : undefined,
        postedVerdicts: (world) => (world.prOpen && cast ? { reviewer: cast.reviewer, security: null } : null)
      })
    )
    expect(observed.outcome).toBe('completed')
    expect(carries(observed)).toEqual(['carry'])
    expect(observed.world.carriedPosts.map((post) => post.seat)).toEqual(['security'])
  })

  test('a restart after the carried post posts no verdict again', async () => {
    const observed = await runV2(
      'claude',
      refusedThenCarried({ restartAfter: { step: 'read-ci-once', beforeResume: () => {} } })
    )
    expect(observed.driverLegs).toBe(2)
    expect(observed.outcome).toBe('completed')
    expect(observed.world.carriedPosts).toHaveLength(2)
  })

  test('a carried post whose read-back names another head stops the publication', async () => {
    const observed = await runV2(
      'claude',
      refusedThenCarried({
        carriedPostBody: (body) => body.replace(/Judged head: \S+/, `Judged head: ${'f'.repeat(40)}`)
      })
    )
    expect(observed.outcome).not.toBe('completed')
    expect(observed.world.ciReads).toBe(0)
  })
})

const LIVE_LINE = 'bun test live.test.ts'

/** Names a vendor, so a host with no sign-in for it cannot run it. */
const VENDOR_LINE = 'bun test claude-live.test.ts'

const LIVE_BODY = `Closes #${TASK}\n\n## Test plan\n\n\`\`\`\nbun test a.test.ts → 0 fail\n\`\`\`\n`

/** The merge check's own grading of a body at the head the pull request holds. */
const graded = (body: string, command: string, head: string) =>
  evaluateTestPlanGate(body, `task/issue-${TASK}`, { liveCommands: [command], head }).verdict

const liveRun = (agent: (typeof AGENTS)[number], scenario: Scenario = {}) =>
  runV2(agent, { live: [LIVE_LINE], stagedBody: LIVE_BODY, ...scenario })

for (const agent of AGENTS) {
  describe(`live record of a first publication (${agent})`, () => {
    test('the passed line is on the body at the opened head before CI is read, and the line ran once', async () => {
      let openAtLiveRun: boolean | undefined
      const observed = await liveRun(agent, {
        after: {
          'run-live-checks': (world) => {
            openAtLiveRun = world.prOpen
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(openAtLiveRun).toBe(false)
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      const head = observed.world.remote
      const atCiRead = observed.world.bodyAtCiRead[0] as string
      expect(atCiRead).toContain(`- [x] **[live]** \`${LIVE_LINE}\` — passed at \`${head}\`, \`3\` passing`)
      expect(graded(atCiRead, LIVE_LINE, head)).toBe('pass')
    })

    test('a refused ready push with an unchanged head records the earlier pass, with one run of the line', async () => {
      const observed = await liveRun(agent, {
        failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
        developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined)
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.readyHeads).toHaveLength(2)
      expect(observed.world.readyHeads[1]).toBe(observed.world.readyHeads[0] as string)
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      expect(graded(observed.world.bodyAtCiRead[0] as string, LIVE_LINE, observed.world.remote)).toBe('pass')
    })

    test('a line the host cannot run is recorded unverified with its reason, and the merge stays held', async () => {
      const observed = await liveRun(agent, { live: [VENDOR_LINE], signedIn: false })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.liveRuns).toEqual([])
      const head = observed.world.remote
      expect(observed.world.body).toContain(
        `- [ ] **[live]** \`${VENDOR_LINE}\` — unverified at \`${head}\`: no claude subscription sign-in`
      )
      expect(graded(observed.world.body, VENDOR_LINE, head)).toBe('fail')
    })

    test('outcomes of another head are not recorded: the line runs again at the carried head', async () => {
      // The refused head takes a merge of a moved default branch: the approvals carry, and the line runs on the merge.
      const observed = await liveRun(agent, {
        failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
        developer: (attempt, world) =>
          attempt === 2
            ? {
                output: confident(90),
                act: () => {
                  world.moveMainWith({ 'other.ts': 'export const other = 1\n' })
                  world.mergeMainWith({}, true)
                }
              }
            : undefined
      })
      expect(observed.outcome).toBe('completed')
      const head = observed.world.remote
      expect(head).not.toBe(observed.world.readyHeads[0] as string)
      expect(observed.world.liveRuns).toEqual([LIVE_LINE, LIVE_LINE])
      expect(observed.world.body).not.toContain(observed.world.readyHeads[0] as string)
      expect(graded(observed.world.body, LIVE_LINE, head)).toBe('pass')
    })

    test('a body that already holds the same record is not written again', async () => {
      let healed = false
      const observed = await liveRun(agent, {
        evidenceResult: () => (healed ? { ok: true } : { ok: false, reason: 'policy_refusal', retryable: false }),
        continueAfterPause: {
          beforeResume: () => {
            healed = true
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.evidenceWrites).toHaveLength(2)
      expect(observed.world.bodyWrites).toHaveLength(1)
    })

    test('a tick the Principal set on an unverified line at the same head stays', async () => {
      const observed = await liveRun(agent, {
        live: [VENDOR_LINE],
        signedIn: false,
        after: {
          'open-pull-request': (world) => {
            world.body = withLiveRecord(world.body, [
              { command: VENDOR_LINE, head: world.remote, outcome: 'unverified', reason: 'earlier', ticked: true }
            ])
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.bodyWrites).toHaveLength(1)
      expect(observed.world.body).toContain(`- [x] **[live]** \`${VENDOR_LINE}\` — unverified`)
      expect(graded(observed.world.body, VENDOR_LINE, observed.world.remote)).toBe('pass')
    })

    test('a brief with no live line reaches the CI read with no body write and no live record', async () => {
      const observed = await runV2(agent, { stagedBody: LIVE_BODY })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.bodyAtCiRead).toHaveLength(1)
      expect(observed.world.bodyWriteAttempts).toBe(0)
      expect(observed.world.body).not.toContain('VINAYA:LIVE')
    })
  })

  describe(`live record that cannot be written (${agent})`, () => {
    test('one failed write is tried exactly once more, and the run goes on', async () => {
      const observed = await liveRun(agent, { bodyWriteFails: (attempt) => attempt === 1 })
      expect(observed.outcome).toBe('completed')
      expect(observed.world.bodyWriteAttempts).toBe(2)
      expect(graded(observed.world.body, LIVE_LINE, observed.world.remote)).toBe('pass')
    })

    test('two failed writes pause as infrastructure before any CI read, naming the pull request and head', async () => {
      const observed = await liveRun(agent, { bodyWriteFails: () => true })
      expect(observed.outcome).toBe('pause:infrastructure')
      expect(observed.world.bodyWriteAttempts).toBe(2)
      expect(observed.world.ciReads).toBe(0)
      expect(observed.world.evidenceWrites).toEqual([])
      const refused = observed.steps.find((step) => step.node === 'read-ci-once')?.stdout
      expect(refused).toContain(`pull request #${PR}`)
      expect(refused).toContain(observed.world.remote)
      expect(observed.rawEvents.filter((event) => event.event === 'paused')).toMatchObject([
        { reason_code: 'infrastructure', cause: 'evidence-not-written' }
      ])
    })

    test('the resume writes the record, and the line ran once in all', async () => {
      let healed = false
      const observed = await liveRun(agent, {
        bodyWriteFails: () => !healed,
        continueAfterPause: {
          beforeResume: () => {
            healed = true
          }
        }
      })
      expect(observed.outcome).toBe('completed')
      expect(observed.driverLegs).toBe(2)
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      expect(graded(observed.world.bodyAtCiRead[0] as string, LIVE_LINE, observed.world.remote)).toBe('pass')
    })
  })
}

// A carried head is a new commit, so the brief's `[live]` lines run on it before the ready push: after a repair of
// a published pull request found by a fresh run, after one inside the run that approved it, and after a refused
// ready push.
const passedAt = (body: string, head: string) =>
  body.includes(`- [x] **[live]** \`${LIVE_LINE}\` — passed at \`${head}\``)

/** A published, approved pull request a fresh run repairs with a merge that leaves its own patch as it was. */
const publishedRepair = (extra: Scenario = {}) => {
  const { scenario, merged } = approvedThenConflicting(KEPT_BOTH, {
    live: [LIVE_LINE],
    stagedBody: LIVE_BODY,
    ...extra
  })
  const setUp = scenario.setUp
  scenario.setUp = async (world) => {
    await setUp?.(world)
    world.body = LIVE_BODY
  }
  return { scenario, merged }
}

/** A run that approves and publishes, then repairs a conflict its own CI read left behind. */
const repairInTheApprovingRun = (extra: Scenario = {}) => {
  const heads = { judged: '', merged: '' }
  const scenario: Scenario = {
    live: [LIVE_LINE],
    stagedBody: LIVE_BODY,
    setUp: (world) => {
      world.moveMainWith({ [ASSERTION]: assertion() })
      world.git('merge', '-q', '--ff-only', world.mainTip())
    },
    reviewer: (role, attempt, world) => {
      if (role === 'code-reviewer' && attempt === 1)
        world.moveMainWith({ [ASSERTION]: assertion(MAIN_CALL), ...MAIN_ONLY })
      return 'approve'
    },
    developer: (attempt, world) =>
      attempt === 1
        ? {
            output: confident(90),
            act: () => {
              heads.judged = world.commitFiles({ [ASSERTION]: assertion(OWN_CALL) }, true)
              world.staged = { title: 'Feat(sample): Do the thing', body: LIVE_BODY }
              world.remoteAfterTurn.push(world.remote)
            }
          }
        : attempt === 2
          ? {
              output: confident(90),
              act: () => {
                heads.merged = world.mergeMainWith({ [ASSERTION]: KEPT_BOTH }, true)
              }
            }
          : undefined,
    ...extra
  }
  return { scenario, heads }
}

/** A turn that only merges a moved default branch, leaving the pull request's own patch as it was. */
const mergeOnly = (attempt: number, world: World) => ({
  output: confident(90),
  act: () => {
    world.moveMainWith({ [`other-${attempt}.ts`]: 'export const other = 1\n' })
    world.mergeMainWith({}, true)
  }
})

/** A refused ready push before any pull request, then turns that only merge the moved default branch. */
const refusedThenMerged = (extra: Scenario = {}): Scenario => ({
  live: [LIVE_LINE],
  stagedBody: LIVE_BODY,
  failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
  developer: (attempt, world) => (attempt === 1 ? undefined : mergeOnly(attempt, world)),
  ...extra
})

for (const agent of AGENTS) {
  describe(`live check on a carried head (${agent})`, () => {
    test('after a repair of a published pull request in a fresh run, the line runs once at the new head', async () => {
      const { scenario, merged } = publishedRepair()
      const observed = await runV2(agent, scenario)
      const head = merged[0] as string
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      expect(observed.spawns['code-reviewer']).toBe(0)
      expect(observed.spawns['security-reviewer']).toBe(0)
      expect(observed.gateRuns).toBe(0)
      expect(passedAt(observed.world.body, head)).toBe(true)
      expect(graded(observed.world.body, LIVE_LINE, head)).toBe('pass')
      const nodes = observed.steps.map((step) => step.node)
      expect(nodes.indexOf('run-live-checks')).toBeGreaterThan(-1)
      expect(nodes.indexOf('run-live-checks')).toBeLessThan(nodes.indexOf('ready-push'))
    })

    test('after a repair inside the run that approved it, the line runs once at the new head', async () => {
      const { scenario, heads } = repairInTheApprovingRun()
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      // Once on the approved head, once on the merge.
      expect(observed.world.liveRuns).toEqual([LIVE_LINE, LIVE_LINE])
      expect(records(observed, 'run-live-checks').map((record) => record.head)).toEqual([heads.judged, heads.merged])
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(passedAt(observed.world.body, heads.merged)).toBe(true)
      expect(graded(observed.world.body, LIVE_LINE, heads.merged)).toBe('pass')
    })
  })

  describe(`live check does not repeat (${agent})`, () => {
    const unchanged = (extra: Scenario = {}): Scenario => ({
      live: [LIVE_LINE],
      stagedBody: LIVE_BODY,
      failingTests: (attempt) => (attempt === 1 ? ['/repo/b.test.ts'] : []),
      developer: (attempt) => (attempt === 2 ? { output: confident(90) } : undefined),
      ...extra
    })
    const ranOnce = (observed: Awaited<ReturnType<typeof runV2>>) => {
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(observed.world.liveRuns).toEqual([LIVE_LINE])
      expect(passedAt(observed.world.body, observed.world.remote)).toBe(true)
      expect(graded(observed.world.body, LIVE_LINE, observed.world.remote)).toBe('pass')
    }

    test('a refused ready push with an unchanged head and no pull request', async () => {
      const observed = await runV2(agent, unchanged())
      expect(records(observed, 'run-live-checks')).toHaveLength(2)
      ranOnce(observed)
    })

    test('a restart behind the live check of a carried head', async () => {
      const observed = await runV2(
        agent,
        unchanged({ restartAfter: { step: 'run-live-checks', occurrence: 2, beforeResume: () => {} } })
      )
      expect(observed.driverLegs).toBe(2)
      ranOnce(observed)
    })
  })

  describe(`live check fails on a carried head (${agent})`, () => {
    test('the Developer gets the failed line and both reviewers judge the next head', async () => {
      // The fix leaves the pull request's own patch as it was: the posted approvals would carry, were they not withdrawn.
      const { scenario, merged } = publishedRepair({ liveFails: (run) => run === 1 })
      const repair = scenario.developer
      scenario.developer = (attempt, world) => (attempt === 2 ? mergeOnly(attempt, world) : repair?.(attempt, world))
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(2)
      expect(observed.prompts.developer[1]).toContain(LIVE_LINE)
      expect(observed.prompts.developer[1]).toContain(merged[0] as string)
      expect(observed.spawns['code-reviewer']).toBe(1)
      expect(observed.spawns['security-reviewer']).toBe(1)
      expect(observed.world.remote).not.toBe(merged[0] as string)
      expect(graded(observed.world.body, LIVE_LINE, observed.world.remote)).toBe('pass')
    })

    test('after a failure in the run that approved the head, an unchanged own patch is reviewed in full', async () => {
      const observed = await runV2(agent, refusedThenMerged({ liveFails: (run) => run === 2 }))
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
      expect(observed.prompts.developer[2]).toContain(LIVE_LINE)
      expect(observed.spawns['code-reviewer']).toBe(2)
      expect(observed.spawns['security-reviewer']).toBe(2)
    })

    test('at the last allowed round the run pauses with max_rounds', async () => {
      const { scenario } = publishedRepair({ liveFails: () => true, policy: { maxRounds: 1 } })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('pause:max_rounds')
      expect(observed.spawns.developer).toBe(1)
      expect(observed.world.readyRuns).toEqual([])
    })

    test('at the last round of the run that approved it, the close is logged once as stopped', async () => {
      const { scenario } = repairInTheApprovingRun({ liveFails: (run) => run === 2, policy: { maxRounds: 1 } })
      const observed = await runV2(agent, scenario)
      expect(observed.outcome).toBe('pause:max_rounds')
      const closes = observed.rawEvents.filter((event) => event.event === 'journal_finalized')
      expect(closes.map((event) => event.result)).toEqual(['stopped'])
      expect(observed.rawEvents.filter((event) => event.event === 'paused')).toHaveLength(1)
    })
  })

  describe(`completion events after a carried live check (${agent})`, () => {
    const loggedOnce = (observed: Awaited<ReturnType<typeof runV2>>) => {
      expect(observed.outcome).toBe('completed')
      expect(carries(observed)).toEqual(['carry'])
      expect(records(observed, 'run-live-checks')).toHaveLength(2)
      const green = observed.rawEvents.filter((event) => event.event === 'round_ended' && event.outcome === 'green')
      expect(green).toHaveLength(1)
      const closes = observed.rawEvents.filter((event) => event.event === 'journal_finalized')
      expect(closes.map((event) => event.result)).toEqual(['merged_ready'])
    }

    test('after a repair in the run that approved it, the round end and the close are each logged once', async () => {
      const { scenario } = repairInTheApprovingRun()
      loggedOnce(await runV2(agent, scenario))
    })

    test('after a refused ready push and a merge, the round end and the close are each logged once', async () => {
      loggedOnce(await runV2(agent, refusedThenMerged()))
    })
  })
}
