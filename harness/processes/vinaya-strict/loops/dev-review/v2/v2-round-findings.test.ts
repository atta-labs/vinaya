import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { acceptedAssumptionsFor, acceptedContestsFor } from '@harness/workflow/executing/actions'
import { AGENTS, confident, review, TASK, runV2, type World, setUpWorld, tearDownWorld } from './v2-world'

// Version 2 of the developer-review Flow, end to end on the shared world:
// contested findings, finding continuity across a restart, and the stored records of a round.

beforeAll(setUpWorld)
afterAll(tearDownWorld)

/**
 * A Developer turn that commits and stages the pull request as the default turn does, reporting `output`. A
 * correction turn answers a rejected result and must leave the head where it was, so `commits` can hold it back.
 */
const reporting =
  (output: (attempt: number) => unknown, commits: (attempt: number) => boolean = () => true) =>
  (attempt: number, world: World): { output: unknown; act: () => void } => ({
    output: output(attempt),
    act: () => {
      if (!commits(attempt)) return
      world.commit(true)
      world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
      world.remoteAfterTurn.push(world.remote)
    }
  })

for (const agent of AGENTS) {
  describe(`a contested finding is judged afresh by its own seat (${agent})`, () => {
    const contest = { findingId: 'R1-CR-1', file: 'sample.ts', line: 1 }
    const codeReviewerRaises = (role: string, attempt: number) =>
      role === 'code-reviewer' && attempt <= 2 ? ('request-changes' as const) : ('approve' as const)
    const contesting = (attempt: number, world: World) =>
      attempt === 2
        ? reporting(() => ({
            turnResult: { ...confident(90, [], [], [contest]).turnResult, summary: 'WHY-IT-IS-WRONG' }
          }))(attempt, world)
        : undefined
    const assessments = (observed: Awaited<ReturnType<typeof runV2>>) =>
      observed.steps.filter((step) => step.node === 'assess-round').map((step) => JSON.parse(step.stdout))

    test('every launch schema names the handoff ids with a file and a line, and carries no prose', async () => {
      const observed = await runV2(agent, {
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('completed')
      const completed = (n: number) => (observed.developerSchemas[n] as any).properties.turnResult.anyOf[0]
      expect(completed(0).required).toContain('contestedFindings')
      expect(completed(0).properties.contestedFindings.maxItems).toBe(0)
      const entry = completed(1).properties.contestedFindings.items
      expect(entry.properties.findingId.enum).toEqual(['R1-CR-1'])
      expect(Object.keys(entry.properties).sort()).toEqual(['file', 'findingId', 'line'])
      expect([...entry.required].sort()).toEqual(['file', 'findingId', 'line'])
      expect(entry.additionalProperties).toBe(false)
      expect(completed(1).properties.contestedFindings.maxItems).toBe(1)
    })

    test('the seat that raised it receives the finding and the cited code, never the reasons; no other prompt does', async () => {
      const observed = await runV2(agent, { developer: contesting, reviewer: codeReviewerRaises })
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
      const second = observed.prompts['code-reviewer'][1]!
      expect(second).toContain('CONTESTED FINDINGS')
      expect(second).toContain('"R1-CR-1"')
      expect(second).toContain('a blocking finding to address')
      expect(second).toMatch(/1\| export const value = \d+/)
      expect(second).not.toContain('WHY-IT-IS-WRONG')
      expect(observed.prompts['security-reviewer'][1]).not.toContain('CONTESTED FINDINGS')
      expect(observed.prompts['code-reviewer'][0]).not.toContain('CONTESTED FINDINGS')
      expect(observed.prompts['code-reviewer'][2]).not.toContain('CONTESTED FINDINGS')
      // The contest decided nothing itself: the fresh review raised the finding again, which upheld it.
      const [, upheldRound] = assessments(observed)
      expect(upheldRound.state.findingLedger.upheld).toHaveLength(1)
      expect(Object.values(upheldRound.state.findingLedger.attempts)).toEqual([0])
    })

    for (const [name, bad, message] of [
      ['a line past the end of the file', { ...contest, line: 99 }, 'is past the end of the file'],
      ['a file the commit does not hold', { ...contest, file: 'missing.ts' }, 'does not exist at the judged commit'],
      ['an id the round never handed over', { ...contest, findingId: 'R9-CR-1' }, 'unknown finding id'],
      ['a path outside the repository', { ...contest, file: '../outside.ts' }, 'not a repository-relative path']
    ] as const) {
      test(`${name} is rejected and corrected, and nothing is handed to a reviewer`, async () => {
        const observed = await runV2(agent, {
          developer: (attempt, world) =>
            attempt === 2
              ? reporting(() => confident(90, [], [], [bad]))(attempt, world)
              : attempt === 3
                ? reporting(
                    () => confident(90, ['R1-CR-1']),
                    () => false
                  )(attempt, world)
                : undefined,
          reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
        })
        expect(observed.outcome).toBe('completed')
        expect(observed.prompts.developer[2]).toContain(message)
        expect(observed.prompts['code-reviewer'][1]).not.toContain('CONTESTED FINDINGS')
      })
    }

    test('a finding is never both contested and addressed', async () => {
      const observed = await runV2(agent, {
        developer: (attempt, world) =>
          attempt === 2
            ? reporting(() => confident(90, ['R1-CR-1'], [], [contest]))(attempt, world)
            : attempt === 3
              ? reporting(
                  () => confident(90, ['R1-CR-1']),
                  () => false
                )(attempt, world)
              : undefined,
        reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
      })
      expect(observed.prompts.developer[2]).toContain('is also listed as addressed')
    })

    test('a finding still open after two actual fix attempts stops with every round report', async () => {
      const observed = await runV2(agent, {
        reviewer: (role) => (role === 'code-reviewer' ? 'request-changes' : 'approve')
      })
      expect(observed.outcome).toBe('pause:repeat_finding')
      expect(observed.spawns.developer).toBe(3)
      const detail = assessments(observed).at(-1).decision.detail as string
      expect(detail).toContain('open after 2 fix attempts')
      for (const n of [1, 2, 3]) expect(detail).toContain(`round ${n} (`)
    })

    test('the spent attempts and the reviewed head survive a restart of the driver', async () => {
      const observed = await runV2(agent, {
        reviewer: (role) => (role === 'code-reviewer' ? 'request-changes' : 'approve'),
        restartAfter: { step: 'assess-round', beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('pause:repeat_finding')
      expect(observed.spawns.developer).toBe(3)
      const detail = assessments(observed).at(-1).decision.detail as string
      expect(detail).toContain('round 1 (')
    })

    test('a contest repeated every round cannot outrun the count: the second contest of an upheld finding is an attempt', async () => {
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        developer: (attempt, world) =>
          attempt >= 2
            ? reporting(() => confident(90, [], [], [{ ...contest, findingId: `R${attempt - 1}-CR-1` }]))(
                attempt,
                world
              )
            : undefined,
        reviewer: (role) => (role === 'code-reviewer' ? 'request-changes' : 'approve')
      })
      // The second contest of the upheld finding spent an attempt; the identity has blocked three reviewed rounds on
      // moving heads, which stops the run one round before the attempts alone would.
      expect(observed.outcome).toBe('pause:no_progress')
      expect(observed.spawns.developer).toBe(3)
      const last = assessments(observed).at(-1)
      expect(Object.values(last.state.findingLedger.attempts)).toEqual([1])
      expect(last.decision.detail).toContain('3 consecutive reviewed rounds')
    })

    test('three comparisons without a decrease stop, even when every round words its finding anew', async () => {
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        // Each wording also sits a hundred lines from the last, outside the window, so no round continues another.
        reviewer: (role, attempt, world, prompt) => {
          if (role !== 'code-reviewer') return 'approve'
          const base = review(role, prompt, world, `reworded flaw number ${'x'.repeat(attempt)}`)
          const findings = base.reviewResult.findings.map((finding) => ({ ...finding, line: 1 + 100 * attempt }))
          return { output: { reviewResult: { ...base.reviewResult, findings } } }
        }
      })
      expect(observed.outcome).toBe('pause:no_progress')
      expect(observed.spawns.developer).toBe(4)
      const detail = assessments(observed).at(-1).decision.detail as string
      expect(detail).toContain('3 consecutive reviewed comparisons')
    })
  })
}

type Role = 'developer' | 'code-reviewer' | 'security-reviewer'

type LedgerJson = {
  attempts: Record<string, number>
  upheld: string[]
  open?: Record<string, { keys: string[] }>
  closed?: Record<string, { keys: string[] }>
  nextId?: number
  streaks?: Record<string, number>
  reports: Array<{
    blocking: string[]
    upheld: string[]
    attempts: Record<string, number>
    identities?: unknown
    labels?: Record<string, string>
  }>
}

/**
 * Rewrites a run's checkpoint to the shape the Engine recorded before loop identities existed: every recorded ledger keyed
 * by finding key with none of the identity fields, and no identity on a handed finding or an accepted contest. Returns how
 * many recorded ledgers were rewritten.
 */
function writeCheckpointBeforeIdentities(file: string): number {
  const db = new Database(file)
  let rewritten = 0
  const legacyLedger = (ledger: LedgerJson): void => {
    const keyOf = (id: string): string => ledger.open?.[id]?.keys.at(-1) ?? ledger.closed?.[id]?.keys.at(-1) ?? id
    const rekey = (record: Record<string, number>): Record<string, number> =>
      Object.fromEntries(Object.entries(record).map(([id, value]) => [keyOf(id), value]))
    ledger.attempts = rekey(ledger.attempts)
    ledger.upheld = ledger.upheld.map(keyOf)
    for (const report of ledger.reports) {
      report.attempts = Object.fromEntries(
        Object.entries(report.attempts).map(([id, value]) => [report.labels?.[id] ?? id, value])
      )
      report.blocking = report.blocking.map((id) => report.labels?.[id] ?? id)
      report.upheld = report.upheld.map((id) => report.labels?.[id] ?? id)
      delete report.identities
      delete report.labels
    }
    delete ledger.open
    delete ledger.closed
    delete ledger.nextId
    delete ledger.streaks
    rewritten += 1
  }
  const visit = (value: unknown): unknown => {
    if (typeof value === 'string' && value.startsWith('{')) {
      let parsed: Record<string, any>
      try {
        parsed = JSON.parse(value)
      } catch {
        return value
      }
      if (parsed.state?.findingLedger !== undefined) legacyLedger(parsed.state.findingLedger as LedgerJson)
      for (const entry of Object.values((parsed.handedFindings ?? {}) as Record<string, { id?: string }>))
        delete entry.id
      for (const contest of (parsed.acceptedContests?.contests ?? []) as Array<{ id?: string }>) delete contest.id
      return JSON.stringify(parsed)
    }
    if (Array.isArray(value)) return value.map(visit)
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, visit(inner)]))
    return value
  }
  const rewrite = (table: 'checkpoints' | 'writes', column: 'checkpoint' | 'value'): void => {
    const rows = db.query(`SELECT rowid AS id, type, ${column} AS bytes FROM ${table}`).all() as Array<{
      id: number
      type: string
      bytes: Uint8Array
    }>
    for (const row of rows) {
      if (row.type !== 'json') continue
      const next = JSON.stringify(visit(JSON.parse(new TextDecoder().decode(row.bytes))))
      db.query(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run(new TextEncoder().encode(next), row.id)
    }
  }
  rewrite('checkpoints', 'checkpoint')
  rewrite('writes', 'value')
  db.close()
  return rewritten
}

for (const agent of AGENTS) {
  describe(`finding continuity across a restart (${agent})`, () => {
    const flaws = { first: 'the first flaw of the change', second: 'the second flaw of the change' }
    /** The code reviewer's verdict naming each of `descriptions` as one blocking finding of the same file. */
    const naming = (role: Role, prompt: string, world: World, ...descriptions: string[]) => {
      const base = review(role, prompt, world, true)
      return {
        output: {
          reviewResult: {
            ...base.reviewResult,
            findings: descriptions.map((description) => ({
              severity: 'BLOCKER',
              file: 'sample.ts',
              // The two flaws sit far apart, so each keeps its own identity between rounds.
              line: description === flaws.second ? 100 : 1,
              description
            }))
          }
        }
      }
    }
    /** Round 1 raises both flaws, rounds 2 raises only the second again, and round 3 approves. */
    const reviewer = (role: Role, attempt: number, world: World, prompt: string) =>
      role !== 'code-reviewer' || attempt >= 3
        ? ('approve' as const)
        : attempt === 1
          ? naming(role, prompt, world, flaws.first, flaws.second)
          : naming(role, prompt, world, flaws.second)
    /** Round 2's turn fixes the first finding and contests the second; every other turn addresses what it was handed. */
    const developer = (attempt: number, world: World) =>
      attempt === 2
        ? reporting(() => confident(90, ['R1-CR-1'], [], [{ findingId: 'R1-CR-2', file: 'sample.ts', line: 1 }]))(
            attempt,
            world
          )
        : undefined
    const assessments = (observed: Awaited<ReturnType<typeof runV2>>) =>
      observed.steps.filter((step) => step.node === 'assess-round').map((step) => JSON.parse(step.stdout))

    test('finding continuity preserves contested ids across restart', async () => {
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        developer,
        reviewer,
        // The driver ends after round 2's assessment, which recorded the upheld contest.
        restartAfter: { step: 'assess-round', occurrence: 2, beforeResume: () => {} }
      })
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
      const [first, second, third] = assessments(observed)
      // Two handed findings of one seat each keep their own lookup entry and their own identity.
      const handed = first.handedFindings as Record<string, { id: string }>
      expect(Object.keys(handed).sort()).toEqual(['R1-CR-1', 'R1-CR-2'])
      const [firstId, secondId] = [handed['R1-CR-1']!.id, handed['R1-CR-2']!.id]
      expect(firstId).not.toBe(secondId)
      expect(Object.keys(first.state.findingLedger.open).sort()).toEqual([firstId, secondId].sort())
      // The contest named the second finding's identity; the fresh review raised it again: upheld, no attempt spent.
      expect(second.state.findingLedger.upheld).toEqual([secondId])
      expect(second.state.findingLedger.attempts).toEqual({ [secondId]: 0 })
      expect(second.state.findingLedger.lastHead).not.toBe(first.state.findingLedger.lastHead)
      // The restarted driver carries both identities, the contest, the reviewed head and the spent attempts forward.
      const ledger = third.state.findingLedger
      expect(Object.keys(ledger.closed).sort()).toEqual([firstId, secondId].sort())
      expect(ledger.upheld).toEqual([secondId])
      expect(ledger.nextId).toBe(3)
      expect(ledger.reports.map((report: { blocking: string[] }) => report.blocking)).toEqual([
        [firstId, secondId].sort(),
        [secondId],
        []
      ])
      expect(ledger.reports[1].attempts).toEqual({ [secondId]: 0 })
      expect(ledger.lastHead).not.toBe(second.state.findingLedger.lastHead)
    }, 60_000)

    test('finding continuity reads a pre-id checkpoint', async () => {
      let rewritten = 0
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        developer,
        reviewer,
        // The driver ends after round 1's assessment; its checkpoint is rewritten to the shape recorded before identities.
        restartAfter: {
          step: 'assess-round',
          beforeResume: ({ checkpointFile }) => {
            rewritten = writeCheckpointBeforeIdentities(checkpointFile)
          }
        }
      })
      expect(rewritten).toBeGreaterThan(0)
      expect(observed.driverLegs).toBe(2)
      expect(observed.outcome).toBe('completed')
      expect(observed.spawns.developer).toBe(3)
      const [, second, third] = assessments(observed)
      // The recorded keys became identities once, each issued once: no duplicate, no id for a key twice.
      const ledger = third.state.findingLedger
      const ids = Object.keys(ledger.closed)
      expect(ids).toHaveLength(2)
      expect(new Set(ids).size).toBe(2)
      expect(ledger.nextId).toBe(3)
      // The contest of the second finding by key was carried, and no attempt was spent twice.
      expect(second.state.findingLedger.upheld).toHaveLength(1)
      expect(Object.values(second.state.findingLedger.attempts)).toEqual([0])
      expect(ledger.upheld).toEqual(second.state.findingLedger.upheld)
      expect(Object.values(ledger.attempts)).toEqual([])
    }, 60_000)
  })
}

for (const agent of AGENTS) {
  describe(`finding continuity claims (${agent})`, () => {
    type Claim = { file?: string; line?: number; description: string; continues?: string | null }
    /** The open identities the staged prior-findings file of a reviewer's prompt lists. */
    const openIdentities = (prompt: string, world: World): string[] => {
      const path = /PRIOR ROUND FINDINGS: (\S+)/.exec(prompt)?.[1]
      if (path === undefined) return []
      const file = existsSync(path) ? path : join(world.worktree, path)
      if (!existsSync(file)) return []
      return [...readFileSync(file, 'utf8').matchAll(/- identity "([^"]+)"/g)].map((m) => m[1]!)
    }
    const raising = (role: Role, prompt: string, world: World, claim: Claim) => {
      const base = review(role, prompt, world, false)
      const { continues, ...rest } = claim
      return {
        output: {
          reviewResult: {
            ...base.reviewResult,
            findings: [
              {
                severity: role === 'code-reviewer' ? 'BLOCKER' : 'HIGH',
                file: 'sample.ts',
                line: 1,
                ...rest,
                ...(continues === undefined ? {} : { continues })
              }
            ]
          }
        }
      }
    }
    const assessments = (observed: Awaited<ReturnType<typeof runV2>>) =>
      observed.steps.filter((step) => step.node === 'assess-round').map((step) => JSON.parse(step.stdout))
    /**
     * Round 1: the code reviewer raises a finding. Round 2 (the seat `seat`, at its second launch): that seat raises
     * `second`, given the identity the staged input lists. Every other review approves.
     */
    const scenario = (
      seat: Role,
      second: (identity: string) => Claim,
      earlier: Claim[] = []
    ): Parameters<typeof runV2>[1] => ({
      policy: { maxRounds: 8 },
      reviewer: (role, attempt, world, prompt) => {
        if (role === 'code-reviewer' && attempt <= earlier.length + 1) {
          const claim = attempt === 1 ? { description: 'the first wording of the flaw' } : earlier[attempt - 2]!
          return raising(role, prompt, world, claim)
        }
        if (role === seat && attempt === earlier.length + 2) {
          const [identity] = openIdentities(prompt, world)
          return raising(role, prompt, world, second(identity ?? 'missing'))
        }
        return 'approve'
      }
    })

    test('finding continuity carries valid claims across seats', async () => {
      const claimed = scenario('security-reviewer', (identity) => ({
        line: 9,
        description: 'a different account of the same defect',
        continues: identity
      }))!
      // Read at each launch: a round's staged copies are removed when its reviews end.
      const listed: Partial<Record<Role, string[][]>> = {}
      const observed = await runV2(agent, {
        ...claimed,
        reviewer: (role, attempt, world, prompt) => {
          const reads = listed[role] ?? []
          listed[role] = [...reads, openIdentities(prompt, world)]
          return claimed.reviewer!(role, attempt, world, prompt)
        }
      })
      expect(observed.outcome).toBe('completed')
      const [first, second] = assessments(observed)
      const identity = Object.keys(first.state.findingLedger.open)[0]!
      // The other seat's finding on another line, in other words, is the same identity: one id issued, one attempt spent.
      expect(Object.keys(second.state.findingLedger.open)).toEqual([identity])
      expect(second.state.findingLedger.nextId).toBe(first.state.findingLedger.nextId)
      expect(second.state.findingLedger.attempts[identity]).toBe(1)
      // Both seats read the same open identity and the field instructions, in the prompt of the next round.
      for (const role of ['code-reviewer', 'security-reviewer'] as const) {
        const prompt = observed.prompts[role][1]!
        expect(prompt).toContain("set a finding's continues to the identity of the open finding")
        expect(listed[role]![1]).toEqual([identity])
      }
      // The claim is data beside the finding, never published in its wording.
      expect(JSON.stringify(observed.published)).not.toContain(`"continues"`)
    }, 60_000)

    test('finding continuity falls back on both vendor paths', async () => {
      // No round carries a claim: each reworded finding sits within the window of the last, and the other seat raises
      // the second. One identity spends both fix attempts and stops the run at the production budget.
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        reviewer: (role, attempt, world, prompt) => {
          if (role === 'code-reviewer' && attempt === 1)
            return raising(role, prompt, world, { line: 1, description: 'the first wording of the flaw' })
          if (role === 'security-reviewer' && attempt === 2)
            return raising(role, prompt, world, { line: 10, description: 'the other seat words the flaw anew' })
          if (role === 'code-reviewer' && attempt === 3)
            return raising(role, prompt, world, { line: 20, description: 'a third account of the same flaw' })
          return 'approve'
        }
      })
      expect(observed.outcome).toBe('pause:repeat_finding')
      const rounds = assessments(observed)
      const identity = Object.keys(rounds[0].state.findingLedger.open)[0]!
      const final = rounds.at(-1)
      expect(Object.keys(final.state.findingLedger.open)).toEqual([identity])
      expect(final.state.findingLedger.nextId).toBe(rounds[0].state.findingLedger.nextId)
      expect(final.state.findingLedger.attempts[identity]).toBe(2)
      expect(final.decision.detail).toContain(identity)
    }, 60_000)

    test('finding continuity ignores unknown claims', async () => {
      const observed = await runV2(
        agent,
        scenario('code-reviewer', () => ({
          line: 500,
          description: 'another flaw entirely',
          continues: 'no-such-loop:F99'
        }))
      )
      expect(observed.outcome).toBe('completed')
      const [first, second] = assessments(observed)
      const identity = Object.keys(first.state.findingLedger.open)[0]!
      expect(Object.keys(second.state.findingLedger.open)).not.toContain(identity)
      expect(Object.keys(second.state.findingLedger.open)).toHaveLength(1)
      expect(Object.keys(second.state.findingLedger.closed)).toEqual([identity])
    }, 60_000)

    test('finding continuity ignores closed claims', async () => {
      // Round 2 raises another flaw, closing the first identity; round 3 claims the closed one.
      let closed = ''
      const observed = await runV2(agent, {
        policy: { maxRounds: 8 },
        reviewer: (role, attempt, world, prompt) => {
          if (role !== 'code-reviewer' || attempt > 3) return 'approve'
          if (attempt === 1) return raising(role, prompt, world, { description: 'the first wording of the flaw' })
          if (attempt === 2) {
            closed = openIdentities(prompt, world)[0] ?? 'missing'
            return raising(role, prompt, world, { line: 500, description: 'a second, unrelated flaw' })
          }
          return raising(role, prompt, world, {
            line: 1000,
            description: 'a third, unrelated flaw',
            continues: closed
          })
        }
      })
      expect(observed.outcome).toBe('completed')
      const [first, second, third] = assessments(observed)
      const firstId = Object.keys(first.state.findingLedger.open)[0]!
      expect(closed).toBe(firstId)
      expect(Object.keys(second.state.findingLedger.closed)).toEqual([firstId])
      // The closed identity is not continued: the round's finding is issued a third identity.
      expect(Object.keys(third.state.findingLedger.open)).toHaveLength(1)
      expect(third.state.findingLedger.open[firstId]).toBeUndefined()
      expect(third.state.findingLedger.nextId).toBe(first.state.findingLedger.nextId + 2)
    }, 60_000)

    test('finding continuity ignores wrong-file claims', async () => {
      const observed = await runV2(
        agent,
        scenario('code-reviewer', (identity) => ({
          file: 'other.ts',
          description: 'a flaw in another file',
          continues: identity
        }))
      )
      expect(observed.outcome).toBe('completed')
      const [first, second] = assessments(observed)
      const identity = Object.keys(first.state.findingLedger.open)[0]!
      expect(Object.keys(second.state.findingLedger.open)).not.toContain(identity)
      expect(Object.values(second.state.findingLedger.open).map((record) => (record as { file: string }).file)).toEqual(
        ['other.ts']
      )
    }, 60_000)

    test('finding continuity accepts absent claims', async () => {
      // An older result omits the field; the nullable wire form sends null. Neither reuses an identity.
      for (const continues of [undefined, null]) {
        const observed = await runV2(
          agent,
          scenario('code-reviewer', () => ({ line: 500, description: 'yet another flaw', continues }))
        )
        expect(observed.outcome).toBe('completed')
        const [first, second] = assessments(observed)
        const identity = Object.keys(first.state.findingLedger.open)[0]!
        expect(Object.keys(second.state.findingLedger.open)).not.toContain(identity)
        expect(Object.keys(second.state.findingLedger.open)).toHaveLength(1)
      }
    }, 120_000)
  })
}

describe('a stored accepted contest stands only for its own round and head', () => {
  const stored = (round: number, head: string) =>
    ({
      'validate-developer-output': {
        kind: 'mechanical',
        exitCode: 0,
        stdout: JSON.stringify({
          acceptedContests: {
            round,
            head,
            contests: [
              {
                findingId: 'R1-CR-1',
                key: 'reviewer:a.ts:fp',
                role: 'reviewer',
                severity: 'BLOCKER',
                location: 'a.ts:1',
                description: 'd',
                file: 'a.ts',
                line: 1
              }
            ]
          }
        })
      }
    }) as never
  test('another round, another head, a malformed record or none supplies no contest', () => {
    expect(acceptedContestsFor(stored(2, 'h1'), 2, 'h1').map((c) => c.key)).toEqual(['reviewer:a.ts:fp'])
    expect(acceptedContestsFor(stored(2, 'h1'), 3, 'h1')).toEqual([])
    expect(acceptedContestsFor(stored(2, 'h1'), 2, 'h2')).toEqual([])
    expect(acceptedContestsFor({} as never, 2, 'h1')).toEqual([])
    const malformed = {
      'validate-developer-output': {
        kind: 'mechanical',
        exitCode: 0,
        stdout: JSON.stringify({ acceptedContests: { round: 2, head: 'h1', contests: [{ key: 1 }] } })
      }
    } as never
    expect(acceptedContestsFor(malformed, 2, 'h1')).toEqual([])
  })
})

describe('a stored accepted record stands only for its own round and head', () => {
  const stored = (round: number, head: string) =>
    ({
      'validate-developer-output': {
        kind: 'mechanical',
        exitCode: 0,
        stdout: JSON.stringify({ acceptedAssumptions: { round, head, assumptions: ['kept'] } })
      }
    }) as never
  test('another round, another head, a malformed record or none supplies no assumptions', () => {
    expect(acceptedAssumptionsFor(stored(2, 'h1'), 2, 'h1')).toEqual(['kept'])
    expect(acceptedAssumptionsFor(stored(2, 'h1'), 3, 'h1')).toEqual([])
    expect(acceptedAssumptionsFor(stored(2, 'h1'), 2, 'h2')).toEqual([])
    expect(acceptedAssumptionsFor({} as never, 2, 'h1')).toEqual([])
    const malformed = {
      'validate-developer-output': {
        kind: 'mechanical',
        exitCode: 0,
        stdout: JSON.stringify({ acceptedAssumptions: { round: 2, head: 'h1', assumptions: [1] } })
      }
    } as never
    expect(acceptedAssumptionsFor(malformed, 2, 'h1')).toEqual([])
  })
})
