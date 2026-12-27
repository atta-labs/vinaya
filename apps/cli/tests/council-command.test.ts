import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import type { Finding, FindingsCoverage } from '@harness/kernel/telemetry/findings/findings'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store'
import { type CheckJudged, known, type RunSummary, unknown } from '@harness/kernel/telemetry/statistics/summary'
import type { StatsPlace } from '@harness/kernel/telemetry/statistics-live'
import type { ReadOnlySessionFacts } from '@harness/workflow/tools/read-only-session/session'
import type { InvestigationSession } from '@harness/workflow/tools/council/investigate'
import { decideProposal, listProposalIds, readProposal, storeProposal } from '@harness/workflow/tools/council/store'
import {
  type CouncilConfig,
  type CouncilDeps,
  readCommitsSince,
  runCouncil
} from '@harness/workflow/integration/council-command'
import { runFindings } from '../src/commands/findings'

const root = mkdtempSync(join(tmpdir(), 'council-command-'))
let repo = ''
let commit = ''
let counter = 0
afterAll(() => rmSync(root, { recursive: true, force: true }))
beforeAll(() => {
  repo = join(root, 'repo')
  mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8' }
    ).trim()
  git('init', '-q')
  writeFileSync(join(repo, 'a.ts'), 'one\ntwo\nthree\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  commit = git('rev-parse', 'HEAD')
})

const SECRET = 'secret-token'
const U = <T = never>() => unknown<T>('not recorded')

function run(id: string, extra: Partial<RunSummary> = {}): RunSummary {
  return {
    runId: known(id),
    traceId: traceIdFor(id),
    workRef: known(`task-${id}`),
    startedAt: known(`2026-12-0${id === 'a' ? 1 : 2}T00:00:00.000Z`),
    endedAt: known('2026-12-03T01:00:00.000Z'),
    finished: true,
    outcome: known('ok'),
    stopRule: known('approved'),
    rounds: known(2),
    totalMs: known(600000),
    timeToGreenMs: known(500000),
    pauses: 0,
    waitedMs: known(0),
    seats: [],
    agentClockMs: U(),
    roundSummaries: [],
    checks: U(),
    failedNames: U(),
    notPassed: [],
    checkTimeMs: U(),
    phaseTimeMs: U(),
    processName: U(),
    processVersion: known('1'),
    flowVersion: U(),
    processDigest: U(),
    pullRequestNumber: U(),
    pullRequestState: U(),
    reverts: 0,
    incidents: 0,
    ...extra
  }
}

const judged = (n: number): CheckJudged => ({
  toolCalls: known(10),
  toolRefused: known(n),
  refusalReasons: known({ 'branch protected': n }),
  checkRuns: known(4),
  notPassed: known(0)
})
const refused = (id: string) => run(id, { checkJudged: known({ 'no-push': judged(2) }) })

const rec = (spanId: string, eventId: string | null): OtelRecord =>
  ({
    kind: eventId === null ? 'span' : 'event',
    traceId: 't',
    spanId,
    parentSpanId: null,
    name: 'n',
    startTime: null,
    time: '1',
    attributes: {},
    resource: {},
    seq: null,
    writerId: null,
    eventId,
    provenance: 'native',
    source: 'local'
  }) as unknown as OtelRecord

const facts = (over: Partial<ReadOnlySessionFacts> = {}): ReadOnlySessionFacts => ({
  cancelled: false,
  terminal: 'success',
  errors: [],
  hasResult: true,
  raw: null,
  sessionId: 's1',
  ...over
})

const established = (over: object = {}) => ({
  investigation: {
    schemaVersion: 1,
    established: true,
    cause: 'the check cannot see the branch',
    kind: 'team-tuning',
    change: { type: 'instructions', description: 'tell the developer to rebase first' },
    expectedEffect: 'fewer refusals',
    missingEvidence: null,
    against: ['two runs never refused'],
    citations: [
      {
        kind: 'record',
        runId: 'a',
        recordId: 'e1',
        path: null,
        lineStart: null,
        lineEnd: null,
        shows: 'the refusal record'
      },
      { kind: 'code', runId: null, recordId: null, path: 'a.ts', lineStart: 1, lineEnd: 3, shows: 'the lines it reads' }
    ],
    ...over
  }
})

type Harness = {
  deps: CouncilDeps
  out: string[]
  err: string[]
  runtimeDir: string
  sessions: InvestigationSession[]
  key: string
}

async function harness(
  options: {
    config?: CouncilConfig
    launch?: (session: InvestigationSession) => ReadOnlySessionFacts
    gitUser?: string | undefined
    summaries?: RunSummary[]
  } = {}
): Promise<Harness> {
  const base = join(root, `case-${counter++}`)
  const folder = join(base, 'logs')
  const runtimeDir = join(base, 'runtime')
  mkdirSync(folder, { recursive: true })
  mkdirSync(runtimeDir, { recursive: true })
  const storeDir = join(base, 'statistics')
  const store = createStatisticsStore(storeDir)
  for (const summary of options.summaries ?? [refused('a'), refused('b'), run('c')]) await store.put(summary)
  const place: StatsPlace = {
    folder,
    storeDir,
    repoRoot: repo,
    server: {
      recordsUrl: 'https://log.example/v1/repos/o/r/otlp/records',
      readHeaders: { authorization: `Bearer $${'{READ_TOKEN}'}` }
    }
  }
  const out: string[] = []
  const err: string[] = []
  const sessions: InvestigationSession[] = []
  const deps: CouncilDeps = {
    place: async () => place,
    runtimeDir: async () => runtimeDir,
    config: () => options.config ?? { findings: { minRuns: 2, count: 2 } },
    env: { READ_TOKEN: SECRET },
    fetch: async () => {
      throw new Error(`connect ECONNREFUSED with ${SECRET}`)
    },
    commit: () => commit,
    commits: readCommitsSince,
    gitUserName: () => ('gitUser' in options ? options.gitUser : 'Ada Lovelace'),
    now: () => new Date('2026-12-23T01:02:03.004Z'),
    readRecords: (runId) => [rec(`span-${runId}`, 'e1'), rec(`span-${runId}-b`, null)],
    launcher: async (session) => {
      sessions.push(session)
      return (options.launch ?? (() => facts({ raw: established() })))(session)
    },
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text)
  }
  // The key the findings show: asked of `vinaya findings` itself, never assumed.
  const probe: string[] = []
  await runFindings(['--json'], {
    place: deps.place,
    config: () => deps.config()?.findings,
    env: deps.env,
    fetch: deps.fetch,
    stdout: (text) => void probe.push(text),
    stderr: () => {}
  })
  const parsed = JSON.parse(probe.join('')) as { findings: { key: string }[] }
  return { deps, out, err, runtimeDir, sessions, key: parsed.findings[0]?.key ?? 'none' }
}

const everything = (h: Harness): string => [...h.out, ...h.err].join('')

describe('vinaya council investigate', () => {
  test('prints every part of the stored proposal', async () => {
    const h = await harness()
    expect(await runCouncil('investigate', [h.key], h.deps)).toBe(0)
    const text = h.out.join('')
    const [id] = listProposalIds(h.runtimeDir)
    expect(id).toBeDefined()
    expect(text).toContain(`Proposal ${id}`)
    expect(text).toContain(`Finding: check-refusal  ${h.key}`)
    expect(text).toContain('Runs read: 2 of 2 behind the finding')
    expect(text).toContain('Cause: the check cannot see the branch')
    expect(text).toContain('record e1 of run a: the refusal record')
    expect(text).toContain('a.ts:1-3: the lines it reads')
    expect(text).toContain('Against:')
    expect(text).toContain('two runs never refused')
    expect(text).toContain('Kind: team-tuning')
    expect(text).toContain('Change: instructions: tell the developer to rebase first')
    expect(text).toContain('Expected effect: fewer refusals')
    expect(text).toContain('Decision: open')
    expect(readProposal(h.runtimeDir, id as string).commit).toBe(commit)
  })

  test('hands the kept messages, the versions and the commits over, and prints no message', async () => {
    const message = 'the zebra hook refused the push: the branch is protected here and nowhere else, so rebase it first'
    const files: Record<string, string> = {}
    let repeat = false
    const h = await harness({
      summaries: [refused('a'), refused('b'), run('c', { processVersion: known('2') })],
      launch: (session) => {
        for (const path of ['log-messages/01-b.txt', 'since-finding/runs.txt', 'since-finding/commits.txt'])
          files[path] = readFileSync(join(session.stagedDir, path), 'utf8')
        return facts({ raw: established(repeat ? { cause: message } : {}) })
      }
    })
    // `c` started when the newest run behind the finding did, so only a later one is counted.
    await createStatisticsStore((await h.deps.place()).storeDir).put(
      run('d', { startedAt: known('2026-12-05T00:00:00.000Z'), processVersion: known('3') })
    )
    mkdirSync(join(h.runtimeDir, 'developer-refusals'))
    writeFileSync(
      join(h.runtimeDir, 'developer-refusals', '7.jsonl'),
      `${JSON.stringify({ id: 'x', kind: 'tool_refusal', tool: 'publish_changes', check: 'no-push', runId: 'b', message })}\n`
    )

    expect(await runCouncil('investigate', [h.key], h.deps)).toBe(0)
    expect(files['log-messages/01-b.txt']).toContain(message)
    expect(files['since-finding/runs.txt']).toContain('run "b", started 2026-12-02T00:00:00.000Z, process version 1')
    expect(files['since-finding/runs.txt']).toContain('(started 2026-12-02T00:00:00.000Z): 1.\n')
    expect(files['since-finding/runs.txt']).toContain('- 3: 1 run(s)')
    expect(files['since-finding/commits.txt']).toContain(`first-parent history of ${commit}`)
    await runCouncil('list', [], h.deps)
    await runCouncil('show', [listProposalIds(h.runtimeDir)[0] as string], h.deps)

    repeat = true
    expect(await runCouncil('investigate', [h.key], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('No proposal was stored (repeats_message)')
    expect(listProposalIds(h.runtimeDir)).toHaveLength(1)
    expect(everything(h)).not.toContain('zebra')
  })

  test('the history is the first-parent commits since the run, newest first, with date, subject and files', () => {
    const dir = join(root, 'history')
    mkdirSync(dir)
    const git = (date: string, ...args: string[]) =>
      execFileSync(
        'git',
        ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
        { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }
      ).trim()
    const change = (date: string, file: string, subject: string) => {
      writeFileSync(join(dir, file), `${subject}\n`)
      git(date, 'add', '.')
      git(date, 'commit', '-q', '-m', subject)
    }
    git('2026-01-01T00:00:00Z', 'init', '-q', '-b', 'main')
    change('2026-01-01T00:00:00Z', 'old.txt', 'before the run')
    git('2026-01-02T00:00:00Z', 'checkout', '-q', '-b', 'side')
    change('2026-03-01T00:00:00Z', 'side.txt', 'on the side branch')
    git('2026-03-01T00:00:00Z', 'checkout', '-q', 'main')
    change('2026-03-02T00:00:00Z', 'main.txt', 'on main')
    git('2026-03-03T00:00:00Z', 'merge', '-q', '--no-ff', '-m', 'merge the side', 'side')
    const head = git('2026-03-03T00:00:00Z', 'rev-parse', 'HEAD')

    const { commits, shallow } = readCommitsSince(dir, '2026-02-01T00:00:00.000Z', head)
    expect(shallow).toBe(false)
    expect(commits.map((c) => [c.subject, c.files])).toEqual([
      ['merge the side', ['side.txt']],
      ['on main', ['main.txt']]
    ])
    expect(commits[0]?.id).toBe(head)
    expect(Date.parse(commits[0]?.date ?? '')).toBe(Date.parse('2026-03-03T00:00:00Z'))
    expect(() => readCommitsSince(dir, '2026-02-01T00:00:00.000Z', 'f'.repeat(40))).toThrow()
  })

  test('says once, before the session, that it started', async () => {
    const h = await harness()
    await runCouncil('investigate', [h.key], h.deps)
    expect(h.out[0]).toContain(`Investigating check-refusal ${h.key} with claude-code`)
    expect(h.out.filter((t) => t.startsWith('Investigating'))).toHaveLength(1)
  })

  test('a cause not established prints that, the missing evidence and no change', async () => {
    const h = await harness({
      launch: () =>
        facts({
          raw: established({
            established: false,
            cause: null,
            kind: null,
            change: null,
            expectedEffect: null,
            missingEvidence: 'the round log',
            citations: []
          })
        })
    })
    expect(await runCouncil('investigate', [h.key], h.deps)).toBe(0)
    const text = h.out.join('')
    expect(text).toContain('Cause: not established')
    expect(text).toContain('Evidence missing: the round log')
    expect(text).not.toContain('Change:')
  })

  test('a key that is not observed is refused by name and starts no session', async () => {
    const h = await harness()
    expect(await runCouncil('investigate', ['no-such-key'], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('"no-such-key"')
    expect(h.sessions).toEqual([])
    expect(listProposalIds(h.runtimeDir)).toEqual([])
  })

  test('the agent and model come from the flags, then from the configuration, then the default', async () => {
    const byFlag = await harness({ config: { findings: { minRuns: 2, count: 2 }, dispatch: { agent: 'codex' } } })
    await runCouncil('investigate', [byFlag.key, '--agent', 'claude', '--model', 'm-1'], byFlag.deps)
    expect(byFlag.sessions[0]?.agent).toBe('claude-code')
    expect(byFlag.sessions[0]?.model).toBe('m-1')

    const byConfig = await harness({ config: { findings: { minRuns: 2, count: 2 }, dispatch: { agent: 'codex' } } })
    await runCouncil('investigate', [byConfig.key], byConfig.deps)
    expect(byConfig.sessions[0]?.agent).toBe('codex')
    expect(byConfig.sessions[0]?.model).toBeUndefined()

    const byDefault = await harness()
    await runCouncil('investigate', [byDefault.key], byDefault.deps)
    expect(byDefault.sessions[0]?.agent).toBe('claude-code')
    expect(byDefault.sessions[0]?.model).toBeUndefined()
  })

  test('council.maxRuns limits the runs read, 20 when absent', async () => {
    // Only the newest run, `b`, is handed over, so the answer cites code alone.
    const limited = await harness({
      config: { findings: { minRuns: 2, count: 2 }, council: { maxRuns: 1 } },
      launch: () => facts({ raw: established({ citations: [established().investigation.citations[1]] }) })
    })
    await runCouncil('investigate', [limited.key], limited.deps)
    expect(limited.out.join('')).toContain('Runs read: 1 of 2 behind the finding')
    expect(limited.out.join('')).toContain('reading up to 1 runs')
    const absent = await harness()
    await runCouncil('investigate', [absent.key], absent.deps)
    expect(absent.out.join('')).toContain('reading up to 20 runs')
  })

  test('an investigation that stores no proposal prints its reason and exits 1', async () => {
    const h = await harness({ launch: () => facts({ hasResult: false, raw: null }) })
    expect(await runCouncil('investigate', [h.key], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('No proposal was stored (missing)')
    expect(listProposalIds(h.runtimeDir)).toEqual([])
  })

  test('a bad flag is refused with the usage and starts no session', async () => {
    for (const args of [[], ['k', '--agent', 'gemini'], ['k', '--nope'], ['k', '--model']]) {
      const h = await harness()
      expect(await runCouncil('investigate', args, h.deps)).toBe(1)
      expect(h.err.join('')).toContain('vinaya council')
      expect(h.sessions).toEqual([])
    }
  })

  test("the read credential's value is in no output", async () => {
    const h = await harness({
      launch: () => facts({ hasResult: false, terminal: 'error', errors: [`denied ${SECRET}`] })
    })
    expect(await runCouncil('investigate', [h.key], h.deps)).toBe(1)
    expect(everything(h)).not.toContain(SECRET)
    expect(h.err.join('')).toContain('$READ_TOKEN')
    const ok = await harness()
    await runCouncil('investigate', [ok.key], ok.deps)
    await runCouncil('list', [], ok.deps)
    expect(everything(ok)).not.toContain(SECRET)
  })
})

const finding = {
  kind: 'check-refusal',
  key: 'no-push',
  count: 4,
  detail: 'refused four times',
  runIds: ['a']
} as unknown as Finding
const coverage = { runsRead: 3, runsKept: 3 } as unknown as FindingsCoverage

function stored(runtimeDir: string, at: string, over: { established?: boolean } = {}) {
  const isEstablished = over.established ?? true
  return storeProposal(
    runtimeDir,
    {
      finding,
      coverage,
      runs: { behind: 1, read: [{ runId: 'a', startedAt: null, records: 2 }], unreadable: [] },
      established: isEstablished,
      cause: isEstablished ? 'a cause' : null,
      kind: isEstablished ? 'team-tuning' : null,
      change: isEstablished ? { type: 'check', description: 'a change' } : null,
      expectedEffect: isEstablished ? 'an effect' : null,
      missingEvidence: isEstablished ? null : 'more',
      against: [],
      citations: [],
      agent: 'codex',
      model: null,
      commit,
      date: at
    },
    new Date(at)
  )
}

describe('vinaya council list, show and decide', () => {
  test('list is newest first, with id, key, date, whether a cause was established and the decision', async () => {
    const h = await harness()
    const older = stored(h.runtimeDir, '2026-12-01T00:00:00.000Z')
    const newer = stored(h.runtimeDir, '2026-12-02T00:00:00.000Z', { established: false })
    decideProposal(h.runtimeDir, older.id, { decision: 'dismissed', name: 'Ada', reason: 'no', date: '2026-12-03' })
    expect(await runCouncil('list', [], h.deps)).toBe(0)
    const lines = h.out.join('').trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe(`${newer.id}  no-push  2026-12-02T00:00:00.000Z  cause not established  open`)
    expect(lines[1]).toBe(`${older.id}  no-push  2026-12-01T00:00:00.000Z  cause established  dismissed`)
  })

  test('a runtime folder that cannot be resolved ends list and decide with a message and exit 1', async () => {
    const h = await harness()
    h.deps.runtimeDir = async () => {
      throw new Error('no remote')
    }
    expect(await runCouncil('list', [], h.deps)).toBe(1)
    expect(await runCouncil('decide', ['x', '--accept', '--reason', 'r'], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('vinaya council: no remote')
  })

  test('list with nothing stored says so and exits 0', async () => {
    const h = await harness()
    expect(await runCouncil('list', [], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('No proposals are stored.')
  })

  test('show prints one proposal whole, and refuses an unknown id', async () => {
    const h = await harness()
    const proposal = stored(h.runtimeDir, '2026-12-01T00:00:00.000Z')
    decideProposal(h.runtimeDir, proposal.id, { decision: 'accepted', name: 'Ada', reason: 'good', date: '2026-12-04' })
    expect(await runCouncil('show', [proposal.id], h.deps)).toBe(0)
    const text = h.out.join('')
    expect(text).toContain(`Proposal ${proposal.id}`)
    expect(text).toContain('Cause: a cause')
    expect(text).toContain('Change: check: a change')
    expect(text).toContain('Decision: accepted by Ada on 2026-12-04: good')
    const missing = await harness()
    expect(await runCouncil('show', ['20261201T000000000Z-deadbeef'], missing.deps)).toBe(1)
    expect(missing.err.join('')).toContain('20261201T000000000Z-deadbeef')
    expect(await runCouncil('show', ['not-an-id'], missing.deps)).toBe(1)
  })

  test('decide stores the Git user name, the reason and the date', async () => {
    const h = await harness()
    const proposal = stored(h.runtimeDir, '2026-12-01T00:00:00.000Z')
    expect(await runCouncil('decide', [proposal.id, '--accept', '--reason', 'worth doing'], h.deps)).toBe(0)
    expect(readProposal(h.runtimeDir, proposal.id).decisions).toEqual([
      { decision: 'accepted', name: 'Ada Lovelace', reason: 'worth doing', date: '2026-12-23T01:02:03.004Z' }
    ])
    expect(await runCouncil('decide', [proposal.id, '--dismiss', '--reason', 'changed my mind'], h.deps)).toBe(0)
    const after = readProposal(h.runtimeDir, proposal.id)
    expect(after.decisions.map((d) => d.decision)).toEqual(['accepted', 'dismissed'])
    expect(h.sessions).toEqual([])
  })

  test('decide is refused with both flags, neither, no reason, an empty reason and no Git user name', async () => {
    const h = await harness()
    const proposal = stored(h.runtimeDir, '2026-12-01T00:00:00.000Z')
    const refusals: string[][] = [
      [proposal.id, '--accept', '--dismiss', '--reason', 'x'],
      [proposal.id, '--reason', 'x'],
      [proposal.id, '--accept'],
      [proposal.id, '--accept', '--reason', '  ']
    ]
    for (const args of refusals) expect(await runCouncil('decide', args, h.deps)).toBe(1)
    const nameless = await harness({ gitUser: undefined })
    const other = stored(nameless.runtimeDir, '2026-12-01T00:00:00.000Z')
    expect(await runCouncil('decide', [other.id, '--accept', '--reason', 'x'], nameless.deps)).toBe(1)
    expect(nameless.err.join('')).toContain('no Git user name is set')
    expect(readProposal(h.runtimeDir, proposal.id).decisions).toEqual([])
    expect(readProposal(nameless.runtimeDir, other.id).decisions).toEqual([])
  })

  test('decide refuses a proposal that is not stored, naming it', async () => {
    const h = await harness()
    expect(await runCouncil('decide', ['20261201T000000000Z-deadbeef', '--accept', '--reason', 'x'], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('20261201T000000000Z-deadbeef')
  })
})
