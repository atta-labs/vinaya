import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import type { Finding, FindingsCoverage } from '@harness/kernel/telemetry/findings/findings'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store'
import { collectSummaries, readRunRecords } from '@harness/kernel/telemetry/statistics/collect'
import { connect, type Timers } from '@attalabs/vinaya-log-sdk/writer'
import { createRunRecorder } from '@harness/kernel/log/run-recorder'
import {
  type CheckJudged,
  known,
  type PauseEntry,
  type RunSummary,
  unknown
} from '@harness/kernel/telemetry/statistics/summary'
import type { StatsPlace } from '@harness/kernel/telemetry/statistics-live'
import type { ReadOnlySessionFacts } from '@harness/workflow/tools/read-only-session/session'
import type { InvestigationSession } from '@harness/workflow/tools/council/investigate'
import {
  decideProposal,
  listProposalIds,
  readProposal,
  readStarts,
  recordStart,
  type Start,
  storeProposal
} from '@harness/workflow/tools/council/store'
import {
  type CouncilConfig,
  type CouncilDeps,
  liveLockProcesses,
  readCommitsSince,
  runCouncil
} from '@harness/workflow/integration/council-command'
import { runFindings } from '../src/commands/findings'
import {
  pauseStatePath,
  type PauseState,
  writePauseState
} from '@harness/workflow/loops/dev-review/driver/pause-resume'
import type { AdviseSession } from '@harness/workflow/tools/council/advise'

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
  storeDir: string
  /** The records written to the Log, in order. */
  written: { eventId: string; record: object }[]
  /** `false` is recording off: a write gives no event id. */
  recording: { on: boolean }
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
  const written: Harness['written'] = []
  const recording = { on: true }
  const write = (record: object): string | undefined => {
    if (!recording.on) return undefined
    const eventId = `writer:${written.length + 1}`
    written.push({ eventId, record })
    return eventId
  }
  const deps: CouncilDeps = {
    log: { stored: write, decided: write },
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
    trustedConfig: () => null,
    pause: () => null,
    taskFacts: () => ({ brief: 'the brief', rulings: [], surface: { in: ['src', '*'], out: ['docs'] } }),
    processes: { self: () => ({ pid: 1, startedAt: null }), alive: () => true },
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
  return { deps, out, err, runtimeDir, sessions, storeDir, written, recording, key: parsed.findings[0]?.key ?? 'none' }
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

  test('hands the kept words of stops over from what the runtime folder holds', async () => {
    let handed = ''
    const h = await harness({
      launch: (session) => {
        handed = readFileSync(join(session.stagedDir, 'log-messages/01-b.txt'), 'utf8')
        return facts({ raw: established() })
      }
    })
    mkdirSync(join(h.runtimeDir, 'run-words'))
    writeFileSync(
      join(h.runtimeDir, 'run-words', '7.jsonl'),
      `${JSON.stringify({ id: 'x', runId: 'b', round: 1, time: '2026-12-02T01:00:00.000Z', type: 'stop', kind: 'escalation', text: 'the zebra check got no answer' })}\n`
    )
    expect(await runCouncil('investigate', [h.key], h.deps)).toBe(0)
    expect(handed).toContain('the zebra check got no answer')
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

  test('of five runs that qualify, the personal number of two is all an investigation reads', async () => {
    const file = join(repo, 'vinaya.config.local.json')
    const saved = { VINAYA_ROLE: process.env.VINAYA_ROLE, GITHUB_ACTIONS: process.env.GITHUB_ACTIONS }
    delete process.env.VINAYA_ROLE
    delete process.env.GITHUB_ACTIONS
    writeFileSync(file, JSON.stringify({ council: { maxRuns: 2 } }))
    try {
      const h = await harness({
        config: { findings: { minRuns: 2, count: 2 }, council: { maxRuns: 4 } },
        summaries: ['a', 'b', 'c', 'd', 'e'].map(refused),
        launch: () => facts({ raw: established({ citations: [established().investigation.citations[1]] }) })
      })
      await runCouncil('investigate', [h.key], h.deps)
      expect(h.out.join('')).toContain('reading up to 2 runs')
      expect(h.out.join('')).toContain('Runs read: 2 of 5 behind the finding')
    } finally {
      rmSync(file, { force: true })
      for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value
    }
  })

  test('a typed `council next` and `council advise` go on with both switched off in the personal file', async () => {
    const file = join(repo, 'vinaya.config.local.json')
    writeFileSync(file, JSON.stringify({ council: { automatic: false, advisor: false } }))
    try {
      const next = await nextHarness([lost('x', 'alpha', 90), lost('y', 'alpha', 90)])
      expect(await next.next()).toBe(0)
      expect(next.sessions).toHaveLength(1)

      const advise = await adviseHarness()
      expect(await advise.ask()).toBe(0)
      expect(advise.asked.length).toBeGreaterThan(0)
    } finally {
      rmSync(file, { force: true })
    }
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

  test("an investigation takes the personal agent, and the flag's agent with one", async () => {
    const file = join(repo, 'vinaya.config.local.json')
    const saved = { VINAYA_ROLE: process.env.VINAYA_ROLE, GITHUB_ACTIONS: process.env.GITHUB_ACTIONS }
    delete process.env.VINAYA_ROLE
    delete process.env.GITHUB_ACTIONS
    writeFileSync(file, JSON.stringify({ dispatch: { agent: 'codex' } }))
    try {
      const config = { findings: { minRuns: 2, count: 2 }, dispatch: { agent: 'claude' as const } }
      const own = await harness({ config })
      await runCouncil('investigate', [own.key], own.deps)
      expect(own.sessions[0]?.agent).toBe('codex')

      const flagged = await harness({ config })
      await runCouncil('investigate', [flagged.key, '--agent', 'claude'], flagged.deps)
      expect(flagged.sessions[0]?.agent).toBe('claude-code')

      writeFileSync(file, JSON.stringify({ dispatch: { agent: 'gemini' } }))
      const bad = await harness({ config })
      expect(await runCouncil('investigate', [bad.key], bad.deps)).toBe(1)
      expect(bad.err.join('')).toContain('dispatch.agent is not valid')
      expect(bad.sessions).toEqual([])
    } finally {
      rmSync(file, { force: true })
      for (const [name, value] of Object.entries(saved)) if (value !== undefined) process.env[name] = value
    }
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

// ── Records, the statistics store and `send` ────────────────────────────────

const storeRecords = (h: Harness) => createStatisticsStore(h.storeDir).findingRecords()

/** A file where the store's folder of records belongs: it can be neither listed nor written. */
const breakStore = (h: Harness): void => writeFileSync(join(h.storeDir, 'finding-records'), 'not a folder')

/** Keeps in the store the record of a proposal that has no file here. */
async function storeOnly(h: Harness, at: string): Promise<string> {
  const { decisions: _decisions, ...content } = stored(join(root, `elsewhere-${counter++}`), at)
  await createStatisticsStore(h.storeDir).putFindingRecord({
    record: 'proposal',
    eventId: `other:${content.id}`,
    at,
    proposalId: content.id,
    finding: { kind: 'check-refusal', key: 'no-push' },
    proposal: content
  })
  return content.id
}

describe('vinaya council records', () => {
  test('an investigation and a decision keep their record under the event id of the written one', async () => {
    const h = await harness()
    await runCouncil('investigate', [h.key], h.deps)
    const [id] = listProposalIds(h.runtimeDir) as [string]
    await runCouncil('decide', [id, '--accept', '--reason', 'yes'], h.deps)
    const records = await storeRecords(h)
    expect(records.map((r) => [r.record, r.eventId, r.unlogged])).toEqual([
      ['proposal', 'writer:1', undefined],
      ['decision', 'writer:2', undefined]
    ])
    expect(h.written).toHaveLength(2)
  })

  test('list and show give a proposal held only in the store, and a decision on it writes no file', async () => {
    const h = await harness()
    const id = await storeOnly(h, '2026-12-01T00:00:00.000Z')
    expect(await runCouncil('list', [], h.deps)).toBe(0)
    expect(h.out.join('')).toContain(`${id}  no-push`)
    expect(await runCouncil('show', [id], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('Cause: a cause')
    expect(await runCouncil('decide', [id, '--dismiss', '--reason', 'no'], h.deps)).toBe(0)
    expect(listProposalIds(h.runtimeDir)).toEqual([])
    expect((await storeRecords(h)).map((r) => r.record)).toEqual(['proposal', 'decision'])
    h.out.length = 0
    await runCouncil('list', [], h.deps)
    expect(h.out.join('')).toContain('dismissed')
  })

  test('with recording off a decision is visible, marked as not written, and sent once later', async () => {
    const h = await harness()
    const id = await storeOnly(h, '2026-12-01T00:00:00.000Z')
    h.recording.on = false
    expect(await runCouncil('decide', [id, '--accept', '--reason', 'yes'], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('No record was written to the Log')
    expect((await storeRecords(h)).at(-1)).toMatchObject({ record: 'decision', unlogged: true })
    await runCouncil('show', [id], h.deps)
    expect(h.out.join('')).toContain('Decision: accepted by Ada Lovelace')

    expect(await runCouncil('send', [], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('nothing was sent')

    h.recording.on = true
    h.out.length = 0
    expect(await runCouncil('send', [], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('Sent 1 record(s).')
    expect(await runCouncil('send', [], h.deps)).toBe(0)
    expect(h.written).toHaveLength(1)
    h.out.length = 0
    await runCouncil('show', [id], h.deps)
    expect(h.out.join('')).not.toContain('Earlier decisions')
  })

  test('send writes every local proposal and decision that has no record, and a second run writes nothing', async () => {
    const h = await harness()
    const proposal = stored(h.runtimeDir, '2026-12-01T00:00:00.000Z')
    decideProposal(h.runtimeDir, proposal.id, { decision: 'accepted', name: 'Ada', reason: 'ok', date: '2026-12-02' })
    decideProposal(h.runtimeDir, proposal.id, { decision: 'dismissed', name: 'Ada', reason: 'no', date: '2026-12-03' })
    expect(await runCouncil('send', [], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('Sent 3 record(s).')
    expect(h.written[0]?.record).toMatchObject({ proposal: { id: proposal.id } })
    expect(h.written[0]?.record).not.toHaveProperty('proposal.decisions')
    expect((await storeRecords(h)).map((r) => r.eventId).sort()).toEqual(['writer:1', 'writer:2', 'writer:3'])
    h.out.length = 0
    expect(await runCouncil('send', [], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('Nothing to send')
    expect(h.written).toHaveLength(3)
  })

  test('send names a proposal file it cannot read and exits 1', async () => {
    const h = await harness()
    const proposal = stored(h.runtimeDir, '2026-12-01T00:00:00.000Z')
    writeFileSync(join(h.runtimeDir, 'council', `${proposal.id}.json`), 'not json')
    expect(await runCouncil('send', [], h.deps)).toBe(1)
    expect(h.err.join('')).toContain(proposal.id)
    expect(h.written).toEqual([])
  })

  test('a store that cannot be written or read is said, and ends with an error', async () => {
    const h = await harness()
    const proposal = stored(h.runtimeDir, '2026-12-01T00:00:00.000Z')
    breakStore(h)
    expect(await runCouncil('investigate', [h.key], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('but the statistics store could not be written')
    h.err.length = 0
    expect(await runCouncil('decide', [proposal.id, '--accept', '--reason', 'x'], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('the decision is stored in the proposal file')
    expect(readProposal(h.runtimeDir, proposal.id).decisions).toHaveLength(1)
    for (const [subcommand, args] of [
      ['list', []],
      ['show', [proposal.id]],
      ['send', []]
    ] as const) {
      h.err.length = 0
      expect(await runCouncil(subcommand, args, h.deps)).toBe(1)
      expect(h.err.join('')).toContain('the statistics store could not be read')
    }
  })

  test('with recording on, collecting the local copy finds one record under the event id of the written one', async () => {
    const h = await harness()
    const logs = join(root, `recorded-${counter++}`)
    const recorder = createRunRecorder({
      runId: () => 'council-decide',
      workRef: () => undefined,
      repository: () => 'o/r',
      place: (repository) => ({ folder: logs, repository }),
      processIdentity: () => undefined,
      sender: () => ({ request: () => {}, remember: () => {}, drain: async () => {} }),
      environment: () => ({}),
      home: () => root,
      // Outside the log folder: a log folder inside the working repository is refused.
      cwd: () => mkdtempSync(join(root, 'recorder-cwd-')),
      onError: (error) => {
        throw error
      }
    })
    const written: (string | undefined)[] = []
    mkdirSync(logs, { recursive: true })
    h.deps.log = {
      stored: (record) => recorder.handle()?.proposal.stored(record),
      decided: (record) => {
        written.push(recorder.handle()?.proposal.decided(record))
        return written.at(-1)
      }
    }
    const id = await storeOnly(h, '2026-12-01T00:00:00.000Z')
    expect(await runCouncil('decide', [id, '--accept', '--reason', 'yes'], h.deps)).toBe(0)
    await recorder.drain()
    await collectSummaries({ folder: join(logs, 'o-r'), storeDir: h.storeDir })
    const decisions = (await storeRecords(h)).filter((r) => r.record === 'decision')
    expect(written[0]).toBeDefined()
    expect(decisions.map((r) => r.eventId)).toEqual([written[0] as string])
    // The local copy holds that record, so it was the collect that did not add it again.
    const fresh = join(root, `fresh-${counter++}`)
    await collectSummaries({ folder: join(logs, 'o-r'), storeDir: fresh })
    expect((await createStatisticsStore(fresh).findingRecords()).map((r) => r.eventId)).toEqual([written[0] as string])
  })
})

// ── `vinaya council next` ───────────────────────────────────────────────────

const NOW = Date.parse('2026-12-23T01:02:03.004Z')
const HOUR = 60 * 60 * 1000
/** The time `hours` before now. */
const ago = (hours: number): string => new Date(NOW - hours * HOUR).toISOString()

/** One pause of `cause`: it began `from` hours ago and ended `to` hours ago, or has not ended. */
const stop = (cause: string, from: number, to: number | null): PauseEntry => ({
  why: 'w',
  cause,
  verifiedCause: null,
  round: 1,
  startedAt: known(ago(from)),
  end: to === null ? unknown('no end of the pause recorded') : known({ at: ago(to), by: 'person' })
})

/** A run that ended `ended` hours ago after a stop of `minutes` minutes for `cause`. */
const lost = (id: string, cause: string, minutes: number, ended = 2): RunSummary =>
  run(id, {
    startedAt: known(ago(ended + minutes / 60)),
    endedAt: known(ago(ended)),
    pauses: 1,
    pauseEntries: known([stop(cause, ended + minutes / 60, ended)])
  })

/** A run with no recorded end. */
const open = (id: string, entries: PauseEntry[]): RunSummary =>
  run(id, {
    startedAt: known(entries[0]?.startedAt?.known ? entries[0].startedAt.value : ago(1)),
    endedAt: unknown('run span not ended'),
    finished: false,
    pauses: entries.length,
    pauseEntries: known(entries)
  })

/** `count` runs whose tasks' changes merged `hours` hours ago. */
const merged = (count: number, hours = 1): RunSummary[] =>
  Array.from({ length: count }, (_, i) =>
    run(`m${hours}-${i}`, {
      endedAt: known(ago(hours)),
      mergedAt: known(ago(hours)),
      pullRequestState: known('merged')
    })
  )

const SETTING = { agent: 'codex' as const, model: 'm-next', merges: 3, minutes: 30, perDay: 5 }
type Setting = typeof SETTING

const codeOnly = () => facts({ raw: established({ citations: [established().investigation.citations[1]] }) })

type NextHarness = Harness & { reads: () => number; clock: (at: number) => void; next: () => Promise<number> }

async function nextHarness(
  summaries: RunSummary[],
  options: {
    setting?: Partial<Setting>
    config?: CouncilConfig
    launch?: (session: InvestigationSession) => ReadOnlySessionFacts
  } = {}
): Promise<NextHarness> {
  const h = await harness({
    summaries,
    launch: options.launch ?? codeOnly,
    ...(options.config === undefined ? {} : { config: options.config })
  })
  const automatic = { ...SETTING, ...options.setting }
  h.deps.trustedConfig = () => ({ council: { automatic } })
  let now = NOW
  h.deps.now = () => new Date(now)
  let reads = 0
  const place = h.deps.place
  h.deps.place = () => {
    reads++
    return place()
  }
  return {
    ...h,
    reads: () => reads,
    clock: (at) => {
      now = at
    },
    next: () => runCouncil('next', [], h.deps)
  }
}

const investigated = (h: Harness): string[] =>
  listProposalIds(h.runtimeDir).map((id) => readProposal(h.runtimeDir, id).finding.key)

const startedAt = (h: Harness, hours: number, key = 'stop-time:other'): void =>
  recordStart(h.runtimeDir, { at: ago(hours), kind: 'stop-time', key, outcome: 'started' })

const proposalOf = (h: Harness, key: string, at: string): void => {
  storeProposal(
    h.runtimeDir,
    {
      finding: { ...finding, kind: 'stop-time', key },
      coverage,
      runs: { behind: 1, read: [], unreadable: [] },
      established: false,
      cause: null,
      kind: null,
      change: null,
      expectedEffect: null,
      missingEvidence: 'more',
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

/** Runs `next` once and returns the key the session was started on, or `null`. */
async function pickedBy(h: NextHarness): Promise<string | null> {
  expect(await h.next()).toBe(0)
  if (h.sessions.length === 0) return null
  const [last] = readStarts(h.runtimeDir).slice(-1)
  return last?.key ?? null
}

describe('council next picks', () => {
  test('the costliest finding of lost time, and stores its proposal', async () => {
    const h = await nextHarness([lost('x', 'alpha', 40), lost('y', 'beta', 90)])
    expect(await pickedBy(h)).toBe('stop-time:beta')
    expect(investigated(h)).toEqual(['stop-time:beta'])
    expect(h.out.join('')).toContain('stop-time:beta lost 90 minutes')
    expect(readStarts(h.runtimeDir)).toEqual([
      {
        at: ago(0),
        kind: 'stop-time',
        key: 'stop-time:beta',
        outcome: `proposal ${listProposalIds(h.runtimeDir)[0]}`
      }
    ])
  })

  test('one with a proposal counts only runs that ended after that was stored', async () => {
    const h = await nextHarness([lost('x', 'alpha', 40), lost('y', 'beta', 90, 10)])
    proposalOf(h, 'stop-time:beta', ago(5))
    expect(await pickedBy(h)).toBe('stop-time:alpha')

    const later = await nextHarness([lost('x', 'alpha', 40), lost('y', 'beta', 90, 10), lost('z', 'beta', 50, 1)])
    proposalOf(later, 'stop-time:beta', ago(5))
    expect(await pickedBy(later)).toBe('stop-time:beta')
    expect(later.out.join('')).toContain('stop-time:beta lost 50 minutes')
  })

  test('one whose investigation started and stored nothing counts from that start', async () => {
    const h = await nextHarness([lost('x', 'alpha', 40), lost('y', 'beta', 90)], {
      launch: () => facts({ hasResult: false, raw: null })
    })
    expect(await h.next()).toBe(1)
    expect(readStarts(h.runtimeDir)[0]).toMatchObject({ key: 'stop-time:beta', outcome: 'no proposal: missing' })
    h.clock(NOW + 2 * HOUR)
    const store = createStatisticsStore((await h.deps.place()).storeDir)
    await store.put(lost('z', 'alpha', 40, -1))
    expect(await h.next()).toBe(1)
    expect(readStarts(h.runtimeDir).map((s) => s.key)).toEqual(['stop-time:beta', 'stop-time:alpha'])
  })

  test('a loss of time although too few runs are left for findings of other kinds', async () => {
    const h = await nextHarness([lost('x', 'alpha', 40)], { config: { findings: { minRuns: 100 } } })
    expect(await pickedBy(h)).toBe('stop-time:alpha')
  })

  test('not one below the set minutes', async () => {
    const h = await nextHarness([lost('x', 'alpha', 20), ...merged(3)])
    startedAt(h, 24 * 6)
    expect(await pickedBy(h)).toBeNull()
    expect(h.out.join('')).toContain('No finding lost 30 minutes')
  })

  test('never one without lost time', async () => {
    const h = await nextHarness([refused('a'), refused('b'), ...merged(3)])
    startedAt(h, 24 * 6)
    expect(await pickedBy(h)).toBeNull()
    expect(h.out.join('')).toContain('No finding lost 30 minutes')
  })

  test('with nothing to pick, no session starts and no start is recorded', async () => {
    const h = await nextHarness(merged(3))
    startedAt(h, 24 * 6)
    expect(await pickedBy(h)).toBeNull()
    expect(readStarts(h.runtimeDir)).toHaveLength(1)
    expect(listProposalIds(h.runtimeDir)).toEqual([])
  })

  test('a stop that has not ended by the time since it began', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90), open('o', [stop('beta', 5, null)])])
    expect(await pickedBy(h)).toBe('stop-time:beta')
    expect(h.out.join('')).toContain('stop-time:beta lost 300 minutes')
  })

  test('a stop that has not ended at most until 24 hours after it began', async () => {
    const beaten = await nextHarness([lost('x', 'alpha', 1441), open('o', [stop('beta', 72, null)])])
    expect(await pickedBy(beaten)).toBe('stop-time:alpha')
    const picked = await nextHarness([lost('x', 'alpha', 1439), open('o', [stop('beta', 72, null)])])
    expect(await pickedBy(picked)).toBe('stop-time:beta')
  })

  test('a stop that has not ended also when a newer stop of the same kind has ended', async () => {
    const h = await nextHarness([lost('x', 'alpha', 400), open('o', [stop('beta', 10, null), stop('beta', 1, 0.5)])])
    expect(await pickedBy(h)).toBe('stop-time:beta')
    expect(h.out.join('')).toContain('stop-time:beta lost 600 minutes')
  })

  test('a stop that has not ended, once looked into, only from then on', async () => {
    const h = await nextHarness([lost('x', 'alpha', 40, 3), open('o', [stop('beta', 10, null)])])
    proposalOf(h, 'stop-time:beta', ago(1 / 3))
    expect(await pickedBy(h)).toBe('stop-time:alpha')
    const again = await nextHarness([open('o', [stop('beta', 10, null)])])
    proposalOf(again, 'stop-time:beta', ago(1))
    expect(await pickedBy(again)).toBe('stop-time:beta')
    expect(again.out.join('')).toContain('stop-time:beta lost 60 minutes')
  })

  test('nothing for a missing stop time of a run that ended', async () => {
    const unended = run('u', {
      endedAt: known(ago(1)),
      pauses: 1,
      pauseEntries: known([stop('beta', 20, null)])
    })
    const h = await nextHarness([lost('x', 'alpha', 40), lost('y', 'beta', 20), unended])
    expect(await pickedBy(h)).toBe('stop-time:alpha')
  })
})

describe('council next is due', () => {
  test('not one merge short of the number, and says how many are missing', async () => {
    const h = await nextHarness([lost('x', 'alpha', 60, 50), ...merged(2)])
    startedAt(h, 40)
    expect(await pickedBy(h)).toBeNull()
    expect(h.out.join('')).toContain('Not due: 2 of 3 tasks merged since the last start (1 missing)')
  })

  test('with the set number of merged tasks', async () => {
    const h = await nextHarness([lost('x', 'alpha', 60, 50), ...merged(3)])
    startedAt(h, 40)
    expect(await pickedBy(h)).toBe('stop-time:alpha')
  })

  test('with the set minutes lost before that', async () => {
    const h = await nextHarness([lost('x', 'alpha', 40)])
    startedAt(h, 40)
    expect(await pickedBy(h)).toBe('stop-time:alpha')
  })

  test('not by a merge from before the last start', async () => {
    const h = await nextHarness(merged(3, 50))
    startedAt(h, 40)
    expect(await pickedBy(h)).toBeNull()
    expect(h.out.join('')).toContain('0 of 3')
  })

  test('not by a finding nobody looked into, which lost the set minutes only before the last start', async () => {
    const h = await nextHarness([lost('x', 'alpha', 600, 50)])
    startedAt(h, 40)
    expect(await pickedBy(h)).toBeNull()
    expect(h.out.join('')).toContain('Not due')
  })

  test('before any start by the last seven days, and not by an older loss', async () => {
    const older = await nextHarness([lost('x', 'alpha', 90, 24 * 8), ...merged(3, 24 * 8)])
    expect(await pickedBy(older)).toBeNull()
    expect(older.out.join('')).toContain('0 of 3 tasks merged in the last seven days')
    const recent = await nextHarness([lost('x', 'alpha', 90, 24 * 6)])
    expect(await pickedBy(recent)).toBe('stop-time:alpha')
  })

  test('not due ends with exit code 0, no session and no start recorded', async () => {
    const h = await nextHarness([lost('x', 'alpha', 20)])
    expect(await h.next()).toBe(0)
    expect(h.sessions).toEqual([])
    expect(h.err).toEqual([])
    expect(readStarts(h.runtimeDir)).toEqual([])
  })
})

/** Types `council next` through the router in a repository whose default branch a stand-in forge client serves. */
function typedNext(checkout: object, defaultBranch: object): { status: number | null; stdout: string } {
  const base = join(root, `typed-${counter++}`)
  const dir = join(base, 'repo')
  const bin = join(base, 'bin')
  const home = join(base, 'home')
  for (const folder of [dir, bin, home]) mkdirSync(folder, { recursive: true })
  execFileSync('git', ['-C', dir, 'init', '-q'])
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://github.com/o/r.git'])
  writeFileSync(join(dir, 'vinaya.config.json'), JSON.stringify(checkout))
  const content = Buffer.from(JSON.stringify(defaultBranch)).toString('base64')
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho ${content}\n`, { mode: 0o755 })
  const result = spawnSyncBudgeted(
    'bun',
    [fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'council', 'next'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...stripVinayaEnv(), HOME: home, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r' }
    }
  )
  return { status: result.status, stdout: String(result.stdout) }
}

const NOT_SET = "`council.automatic` is not set in the default branch's configuration, so no session was started."

describe('council next setting', () => {
  const nothing = async (h: NextHarness, status: number): Promise<void> => {
    expect(await h.next()).toBe(status)
    expect(h.sessions).toEqual([])
    expect(h.reads()).toBe(0)
    expect(everything(h)).toContain('no session was started')
  }

  test('no setting starts nothing, reads no Log and says so', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90)])
    h.deps.trustedConfig = () => ({ council: { maxRuns: 3 } })
    await nothing(h, 0)
  })

  test('an unreadable default branch starts nothing, reads no Log and says so', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90)])
    h.deps.trustedConfig = () => {
      throw new Error('the forge did not answer')
    }
    await nothing(h, 1)
    expect(h.err.join('')).toContain('the forge did not answer')
  })

  test('a setting only in the checkout starts nothing', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90)])
    h.deps.config = () => ({ council: { automatic: SETTING } })
    h.deps.trustedConfig = () => null
    await nothing(h, 0)
  })

  test('the agent and the model of the setting reach the session; the run limit is council.maxRuns', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90), lost('y', 'alpha', 90)], {
      config: { council: { maxRuns: 1 }, dispatch: { agent: 'claude' } }
    })
    expect(await h.next()).toBe(0)
    expect(h.sessions[0]?.agent).toBe('codex')
    expect(h.sessions[0]?.model).toBe('m-next')
    expect(h.out.join('')).toContain('reading up to 1 runs')
  })

  test('with the live dependencies, a setting only in the checkout starts nothing', () => {
    const typed = typedNext({ council: { automatic: SETTING } }, {})
    expect(typed.stdout).toContain(NOT_SET)
    expect(typed.status).toBe(0)
  })
})

describe('council next route', () => {
  test('the command typed through the router reaches this code', () => {
    const typed = typedNext({}, {})
    expect(typed.stdout).toContain(NOT_SET)
    expect(typed.status).toBe(0)
  })
})

describe('council next limit', () => {
  test('the start after the limit is refused until 24 hours have passed, and reads no records', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90), lost('y', 'beta', 60)], { setting: { perDay: 1 } })
    expect(await h.next()).toBe(0)
    h.clock(NOW + 23 * HOUR)
    expect(await h.next()).toBe(0)
    expect(h.sessions).toHaveLength(1)
    expect(h.reads()).toBe(1)
    expect(h.out.join('')).toContain('The limit of 1 investigation(s) in 24 hours is reached')
    h.clock(NOW + 24 * HOUR)
    const store = createStatisticsStore((await h.deps.place()).storeDir)
    await store.put(lost('z', 'gamma', 60, -20))
    expect(await h.next()).toBe(0)
    expect(h.sessions).toHaveLength(2)
  })

  test('an investigation that stored nothing counts', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90)], {
      setting: { perDay: 1 },
      launch: () => facts({ hasResult: false, raw: null })
    })
    expect(await h.next()).toBe(1)
    expect(await h.next()).toBe(0)
    expect(h.sessions).toHaveLength(1)
    expect(h.reads()).toBe(1)
  })

  test('one whose process was killed counts: the start is written before the session', async () => {
    let written: unknown
    const first = await nextHarness([lost('x', 'alpha', 90)], {
      launch: () => {
        written = readStarts(first.runtimeDir)[0]
        return codeOnly()
      }
    })
    await first.next()
    expect(written).toMatchObject({ key: 'stop-time:alpha', outcome: 'started' })

    const after = await nextHarness([lost('x', 'alpha', 90)], { setting: { perDay: 1 } })
    recordStart(after.runtimeDir, written as Start)
    expect(await after.next()).toBe(0)
    expect(after.sessions).toEqual([])
    expect(after.reads()).toBe(0)
  })

  test('two commands at once start one session, and the second reads no records', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90)])
    expect(await Promise.all([h.next(), h.next()])).toEqual([0, 0])
    expect(h.sessions).toHaveLength(1)
    expect(h.reads()).toBe(1)
    expect(h.out.join('')).toContain('Another `vinaya council next` is running')
    // The lock is released when the command ends.
    h.clock(NOW + HOUR)
    expect(await h.next()).toBe(0)
    expect(h.reads()).toBe(2)
  })

  test('a lock whose process is gone does not block, and a running one does', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90)])
    mkdirSync(join(h.runtimeDir, 'council-lock'))
    writeFileSync(join(h.runtimeDir, 'council-lock', '4.json'), JSON.stringify({ pid: 4242, startedAt: null }))
    expect(await h.next()).toBe(0)
    expect(h.sessions).toEqual([])
    h.deps.processes = { self: () => ({ pid: 1, startedAt: null }), alive: () => false }
    expect(await h.next()).toBe(0)
    expect(h.sessions).toHaveLength(1)
  })

  test('the live lock tells a running process from one that is gone', () => {
    expect(liveLockProcesses.alive(liveLockProcesses.self())).toBe(true)
    // Above the highest process id either macOS or Linux hands out.
    expect(liveLockProcesses.alive({ pid: 4_194_305, startedAt: null })).toBe(false)
  })

  test('a paused computer starts none', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90)])
    h.deps.pause = () => ({ kind: 'paused', pausedBy: 'Ada', pausedAt: ago(1) })
    expect(await h.next()).toBe(0)
    expect(h.sessions).toEqual([])
    expect(h.reads()).toBe(0)
    expect(h.out.join('')).toContain('this computer is paused')
  })

  test('a computer paused while the records were read starts none and records no start', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90)])
    let asked = 0
    h.deps.pause = () => (asked++ === 0 ? null : { kind: 'paused', pausedBy: 'Ada', pausedAt: ago(0) })
    expect(await h.next()).toBe(0)
    expect(h.sessions).toEqual([])
    expect(readStarts(h.runtimeDir)).toEqual([])
  })

  test('a record of starts that cannot be read starts nothing', async () => {
    const h = await nextHarness([lost('x', 'alpha', 90)])
    writeFileSync(join(h.runtimeDir, 'council-starts.json'), '{')
    expect(await h.next()).toBe(1)
    expect(h.sessions).toEqual([])
    expect(h.reads()).toBe(0)
  })
})

// ── council advise ──────────────────────────────────────────────────────────

const ADVISOR = { agent: 'claude' as const, model: 'm-adv', checkerModel: 'm-check', perDay: 3 }
const CITED = { kind: 'code', runId: null, recordId: null, path: 'a.ts', lineStart: 1, lineEnd: 2, shows: 'it' }
const ruled = (over: object = {}) => ({
  advice: {
    schemaVersion: 1,
    ruling: 'Keep the name.',
    personDecides: null,
    changedFiles: ['a.ts'],
    citations: [CITED],
    ...over
  }
})
const judged_ = (verdict: string) => ({ judgement: { schemaVersion: 1, verdict, reason: 'seen', citations: [CITED] } })

const held = (over: Partial<PauseState> = {}, decisions = ['proceed_as_briefed', 'amend_brief']): PauseState => {
  const base = {
    task: 7,
    round: 1,
    head: commit,
    branch: 'task/x/1',
    prNumber: null,
    reason: 'escalation' as const,
    pausedAt: '2026-12-22T00:00:00.000Z',
    escalationId: `7-1-${commit}`,
    ...over
  }
  return {
    ...base,
    acceptedResult: {
      status: 'needs_ruling',
      task: base.task,
      round: base.round,
      head: base.head,
      escalationId: base.escalationId,
      question: 'Which name?',
      decisions,
      summary: 'a name'
    }
  }
}

async function adviseHarness(
  options: { pause?: PauseState | null; advice?: object; verdict?: string; setting?: Partial<typeof ADVISOR> } = {}
) {
  const h = await harness()
  const asked: AdviseSession[] = []
  h.deps.trustedConfig = () => ({ council: { advisor: { ...ADVISOR, ...options.setting } } })
  h.deps.adviseLauncher = async (session) => {
    asked.push(session)
    return facts({
      raw: session.role === 'council-advisor' ? (options.advice ?? ruled()) : judged_(options.verdict ?? 'holds')
    })
  }
  const pause = options.pause === undefined ? held() : options.pause
  if (pause !== null) writePauseState(h.runtimeDir, pause)
  const bytes = (): string | null => (pause === null ? null : readFileSync(pauseStatePath(h.runtimeDir, 7), 'utf8'))
  return { ...h, asked, bytes, ask: () => runCouncil('advise', ['7'], h.deps) }
}

describe('council advise starts no session and says why', () => {
  type AdviseHarness = Awaited<ReturnType<typeof adviseHarness>>
  const cases: [string, Parameters<typeof adviseHarness>[0], (h: AdviseHarness) => void, string][] = [
    [
      'with no setting',
      {},
      (h) => {
        h.deps.trustedConfig = () => null
      },
      '`council.advisor` is not set'
    ],
    [
      'with a setting only in the working tree',
      {},
      (h) => {
        h.deps.trustedConfig = () => null
        h.deps.config = () => ({ council: { advisor: ADVISOR } })
      },
      '`council.advisor` is not set'
    ],
    [
      'with the computer paused',
      {},
      (h) => {
        h.deps.pause = () => ({ kind: 'paused', pausedBy: 'Ada', pausedAt: ago(1) })
      },
      'this computer is paused'
    ],
    ['for a question that offers widen_surface', { pause: held({}, ['widen_surface']) }, () => {}, 'widen_surface'],
    [
      'for a pause with no question',
      { pause: { ...held(), acceptedResult: undefined } },
      () => {},
      'holds no accepted question'
    ],
    ['with no pause', { pause: null }, () => {}, 'holds no pause']
  ]
  for (const [name, options, arrange, why] of cases) {
    test(name, async () => {
      const h = await adviseHarness(options)
      arrange(h)
      const before = h.bytes()
      expect(await h.ask()).toBe(0)
      expect(h.asked).toEqual([])
      expect(h.out.join('')).toContain('No session was started for task 7')
      expect(h.out.join('')).toContain(why)
      expect(h.bytes()).toBe(before)
    })
  }

  test('with the limit reached', async () => {
    const h = await adviseHarness({ setting: { perDay: 1 } })
    expect(await h.ask()).toBe(0)
    writePauseState(h.runtimeDir, held({ round: 2, escalationId: `7-2-${commit}` }))
    expect(await h.ask()).toBe(0)
    expect(h.asked).toHaveLength(2)
    expect(h.out.join('')).toContain('the limit of 1 question(s) in 24 hours is reached')
  })

  test('and exits 1 when the setting cannot be read', async () => {
    const h = await adviseHarness()
    h.deps.trustedConfig = () => {
      throw new Error('no forge')
    }
    expect(await h.ask()).toBe(1)
    expect(h.asked).toEqual([])
    expect(h.err.join('')).toContain('no forge')
  })
})

describe('a person judges what the Advisor kept', () => {
  type AdviseHarness = Awaited<ReturnType<typeof adviseHarness>>

  /** Asks the questions of rounds 1 to `count`, and returns the outcome ids, round by round. */
  async function asked(h: AdviseHarness, count: number): Promise<string[]> {
    const ids: string[] = []
    for (let round = 1; round <= count; round++) {
      writePauseState(h.runtimeDir, held({ round, escalationId: `7-${round}-${commit}` }))
      await h.ask()
      ids.push(`7-${round}-${commit}`)
    }
    h.out.length = 0
    return ids
  }
  const logged = async (h: AdviseHarness) => createStatisticsStore(h.storeDir).findingRecords()

  test('show prints an outcome whole', async () => {
    const h = await adviseHarness()
    const [id] = (await asked(h, 1)) as [string]
    expect(await runCouncil('show', [id], h.deps)).toBe(0)
    const text = h.out.join('')
    expect(text).toContain(`Outcome ${id}`)
    expect(text).toContain('Keep the name.')
    expect(text).toContain('a.ts:1-2: it')
    expect(text).toContain('The check: seen')
    expect(text).toContain('Judgement: not judged')
  })

  test('decide keeps the judgement in the outcome’s file, not among the proposal records', async () => {
    const h = await adviseHarness()
    const [id] = (await asked(h, 1)) as [string]
    expect(await runCouncil('decide', [id, '--accept', '--reason', 'right'], h.deps)).toBe(0)
    expect(await runCouncil('decide', [id, '--dismiss', '--reason', 'on reflection'], h.deps)).toBe(0)
    const kept = JSON.parse(readFileSync(join(h.runtimeDir, 'advisor', `${id}.json`), 'utf8'))
    expect(kept.judgements).toEqual([
      { judgement: 'accepted', name: 'Ada Lovelace', reason: 'right', date: '2026-12-23T01:02:03.004Z' },
      { judgement: 'dismissed', name: 'Ada Lovelace', reason: 'on reflection', date: '2026-12-23T01:02:03.004Z' }
    ])
    expect(kept.outcome.kind).toBe('ruling')
    expect(await logged(h)).toEqual([])
    h.out.length = 0
    expect(await runCouncil('show', [id], h.deps)).toBe(0)
    expect(h.out.join('')).toContain('Judgement: dismissed by Ada Lovelace')
    expect(h.out.join('')).toContain('accepted by Ada Lovelace')
  })

  test('accepting and dismissing an outcome each leave one record with the name, also after the pause is gone', async () => {
    const h = await adviseHarness()
    const logs = join(root, `decided-${counter++}`)
    mkdirSync(logs, { recursive: true })
    const recorder = createRunRecorder({
      runId: () => 'council-decide-own',
      workRef: () => undefined,
      repository: () => 'o/r',
      place: (repository) => ({ folder: logs, repository }),
      processIdentity: () => undefined,
      sender: () => ({ request: () => {}, remember: () => {}, drain: async () => {} }),
      environment: () => ({}),
      home: () => root,
      cwd: () => mkdtempSync(join(root, 'decided-cwd-')),
      onError: (error) => {
        throw error
      }
    })
    const at = (scope: { task: number; runId?: string }) =>
      recorder.handle(scope.runId, undefined, String(scope.task))?.advice
    const [first, second] = (await asked(h, 2)) as [string, string]
    h.deps.adviceLog = {
      asked: () => {},
      notAsked: () => {},
      answered: () => {},
      checked: () => {},
      decided: (record, scope) => at(scope)?.decided({ ...record, issue: scope.task }),
      runOf: () => 'the-paused-run'
    }
    rmSync(pauseStatePath(h.runtimeDir, 7))
    expect(await runCouncil('decide', [first, '--accept', '--reason', 'unsaid words'], h.deps)).toBe(0)
    expect(await runCouncil('decide', [second, '--dismiss', '--reason', 'unsaid words'], h.deps)).toBe(0)
    await recorder.drain()
    const lines = (readdirSync(logs, { recursive: true }) as string[])
      .map((name) => join(logs, name))
      .filter((path) => statSync(path).isFile())
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n')
    expect(lines).not.toContain('unsaid words')
    const records = await readRunRecords({ folder: join(logs, 'o-r') }, 'the-paused-run')
    const said = records
      .filter((record) => record.name === 'vinaya.advice.decided')
      .map((record) => JSON.stringify(record))
    expect(said).toHaveLength(2)
    for (const [i, [id, decision]] of [
      [first, 'accepted'],
      [second, 'dismissed']
    ].entries()) {
      expect(said[i]).toContain(id as string)
      expect(said[i]).toContain(decision as string)
      expect(said[i]).toContain('Ada Lovelace')
    }
  })

  test('a decision without a reason is refused', async () => {
    const h = await adviseHarness()
    const [id] = (await asked(h, 1)) as [string]
    expect(await runCouncil('decide', [id, '--accept'], h.deps)).toBe(1)
    expect(await runCouncil('decide', [id, '--accept', '--reason', ' '], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('--reason <text> is needed')
    expect(readFileSync(join(h.runtimeDir, 'advisor', `${id}.json`), 'utf8')).not.toContain('judgements')
  })

  test('list counts the rulings that hold, those judged and those accepted, beside all outcomes', async () => {
    const h = await adviseHarness()
    const [first, second] = (await asked(h, 3)) as [string, string, string]
    const person = ruled({ ruling: null, personDecides: 'money', changedFiles: [] })
    h.deps.adviseLauncher = async () => facts({ raw: person })
    writePauseState(h.runtimeDir, held({ round: 4, escalationId: `7-4-${commit}` }))
    h.deps.trustedConfig = () => ({ council: { advisor: { ...ADVISOR, perDay: 9 } } })
    await h.ask()
    await runCouncil('decide', [first, '--accept', '--reason', 'r'], h.deps)
    await runCouncil('decide', [second, '--dismiss', '--reason', 'r'], h.deps)
    await runCouncil('decide', [`7-4-${commit}`, '--accept', '--reason', 'r'], h.deps)
    h.out.length = 0
    expect(await runCouncil('list', [], h.deps)).toBe(0)
    const lines = h.out.join('').trim().split('\n')
    expect(lines[0]).toBe('No proposals are stored.')
    expect(lines.find((l) => l.startsWith(first))).toContain('ruling that holds  accepted')
    expect(lines.at(-1)).toBe('4 outcome(s); rulings that hold: 3, judged: 2, accepted: 1.')
  })

  test('a proposal comes before the outcomes, and an unknown id is refused', async () => {
    const h = await adviseHarness()
    const [id] = (await asked(h, 1)) as [string]
    const proposal = stored(h.runtimeDir, '2026-12-01T00:00:00.000Z')
    expect(await runCouncil('list', [], h.deps)).toBe(0)
    const lines = h.out.join('').split('\n')
    expect(lines[0]).toStartWith(proposal.id)
    expect(lines.findIndex((l) => l.startsWith(id))).toBeGreaterThan(0)
    expect(await runCouncil('show', ['nothing'], h.deps)).toBe(1)
    expect(await runCouncil('decide', ['nothing', '--accept', '--reason', 'r'], h.deps)).toBe(1)
    expect(h.err.join('')).toContain('"nothing" cannot be decided')
  })
})

describe('council advise prints what a person can run', () => {
  const rulingFileIn = (text: string): string => /The text is in (\S+)/.exec(text)?.[1] ?? ''

  test('the text file and the command for the Issue, also when asked again', async () => {
    const h = await adviseHarness()
    const before = h.bytes()
    expect(await h.ask()).toBe(0)
    const text = h.out.join('')
    const file = rulingFileIn(text)
    expect(readFileSync(file, 'utf8')).toBe('Keep the name.\n')
    expect(text).toContain(`vinaya task rule 7 --kind answer --file ${file}`)
    expect(text).not.toContain('vinaya pr rule')
    h.out.length = 0
    expect(await h.ask()).toBe(0)
    expect(h.out.join('')).toContain(`vinaya task rule 7 --kind answer --file ${file}`)
    expect(h.asked).toHaveLength(2)
    expect(h.bytes()).toBe(before)
  })

  test('the command for the pull request when the pause has one', async () => {
    const h = await adviseHarness({ pause: held({ prNumber: 41 }) })
    const before = h.bytes()
    expect(await h.ask()).toBe(0)
    expect(h.out.join('')).toContain('vinaya pr rule 41 --kind answer --file ')
    expect(h.out.join('')).not.toContain('vinaya task rule')
    expect(h.bytes()).toBe(before)
  })

  const others: [string, Parameters<typeof adviseHarness>[0], number][] = [
    ['a person must decide', { advice: ruled({ ruling: null, personDecides: 'money', changedFiles: [] }) }, 0],
    ['a refused answer', { advice: ruled({ citations: [] }) }, 1],
    ['a ruling judged wrong', { verdict: 'wrong' }, 1],
    ['a ruling not proven', { verdict: 'not_proven' }, 1]
  ]
  for (const [name, options, code] of others) {
    test(`no command for ${name}`, async () => {
      const h = await adviseHarness(options)
      const before = h.bytes()
      expect(await h.ask()).toBe(code)
      const text = h.out.join('')
      expect(text).toContain('Question 7-1-')
      expect(text).not.toContain('task rule')
      expect(text).not.toContain('pr rule')
      expect(h.bytes()).toBe(before)
    })
  }
})

// ── what the Log is told of `council advise` ────────────────────────────────

/** A harness whose records of the Advisor go to a real Log folder, through a recorder of its own. */
async function loggedAdvise(
  options: Parameters<typeof adviseHarness>[0] = {},
  over: { folder?: 'blocked' | 'off'; timers?: Timers } = {}
) {
  const h = await adviseHarness(options)
  const logs = join(root, `advice-log-${counter++}`)
  if (over.folder === 'blocked') writeFileSync(logs, 'not a folder')
  const recorder = createRunRecorder({
    runId: () => 'council-advise-own',
    workRef: () => undefined,
    repository: () => 'o/r',
    place: (repository) => (over.folder === 'off' ? undefined : { folder: logs, repository }),
    processIdentity: () => undefined,
    sender: () => ({ request: () => {}, remember: () => {}, drain: async () => {} }),
    environment: () => ({}),
    home: () => root,
    cwd: () => mkdtempSync(join(root, 'advice-cwd-')),
    onError: () => {},
    connect: (given) => connect({ ...given, ...(over.timers === undefined ? {} : { timers: over.timers }) })
  })
  const at = (scope: { task: number; runId?: string }) =>
    recorder.handle(scope.runId, undefined, String(scope.task))?.advice
  h.deps.adviceLog = {
    asked: (record, scope) => at(scope)?.asked({ ...record, issue: scope.task }),
    notAsked: (record, scope) => at(scope)?.notAsked({ ...record, issue: scope.task }),
    answered: (record, scope) => at(scope)?.answered({ ...record, issue: scope.task }),
    checked: (record, scope) => at(scope)?.checked({ ...record, issue: scope.task }),
    decided: (record, scope) => at(scope)?.decided({ ...record, issue: scope.task }),
    runOf: () => 'the-paused-run'
  }
  const read = async (runId = 'the-paused-run') => {
    await recorder.drain()
    return readRunRecords({ folder: join(logs, 'o-r') }, runId)
  }
  /** Every line of every file under the Log folder. */
  const everyLine = async (): Promise<string> => {
    await recorder.drain()
    return (readdirSync(logs, { recursive: true }) as string[])
      .map((name) => join(logs, name))
      .filter((path) => statSync(path).isFile())
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n')
  }
  return { ...h, read, everyLine }
}

const said = (record: OtelRecord) => [
  record.name.replace('vinaya.advice.', ''),
  record.attributes['vinaya.advice.outcome'] ?? null,
  record.attributes['vinaya.reason'] ?? null
]

const failing =
  (role: AdviseSession['role']) =>
  async (session: AdviseSession): Promise<ReadOnlySessionFacts> => {
    if (session.role === role) return facts({ hasResult: false })
    return facts({ raw: ruled() })
  }

describe('council advise writes its records to the Log', () => {
  type Logged = Awaited<ReturnType<typeof loggedAdvise>>
  const ASKED = ['asked', null, null]
  const ANSWERED = ['answered', 'ruling', null]
  const cases: [string, Parameters<typeof adviseHarness>[0], (h: Logged) => void, unknown[]][] = [
    ['a ruling that holds', {}, () => {}, [ASKED, ANSWERED, ['checked', 'holds', null]]],
    ['a ruling that is wrong', { verdict: 'wrong' }, () => {}, [ASKED, ANSWERED, ['checked', 'wrong', null]]],
    [
      'a ruling not checked',
      {},
      (h) => {
        h.deps.adviseLauncher = failing('council-checker')
      },
      [ASKED, ANSWERED, ['checked', 'unchecked', 'missing']]
    ],
    [
      'an answer a person must decide',
      { advice: ruled({ ruling: null, personDecides: 'money', changedFiles: [] }) },
      () => {},
      [ASKED, ['answered', 'person', null]]
    ],
    ['a refused answer', { advice: ruled({ citations: [] }) }, () => {}, [ASKED, ['answered', 'refused', 'uncited']]],
    [
      'a session without an answer',
      {},
      (h) => {
        h.deps.adviseLauncher = failing('council-advisor')
      },
      [ASKED, ['answered', 'no_answer', 'missing']]
    ]
  ]
  for (const [name, options, arrange, records] of cases) {
    test(`${name}: exactly its records, under the paused run and its task, with one id`, async () => {
      const h = await loggedAdvise(options)
      arrange(h)
      await h.ask()
      const written = await h.read()
      expect(written.map(said)).toEqual(records as never)
      for (const record of written) {
        expect(record.attributes['vinaya.advice.id']).toBe(`7-1-${commit}`)
        expect(record.attributes['vinaya.advice.issue']).toBe(7)
        expect(record.attributes['vinaya.work.ref']).toBe('7')
      }
      expect(await h.read('council-advise-own')).toEqual([])
    })
  }

  test('a pause with no escalation record gives the records their task alone', async () => {
    const h = await loggedAdvise()
    h.deps.adviceLog = { ...h.deps.adviceLog!, runOf: () => undefined }
    await h.ask()
    expect(await h.read()).toEqual([])
    const own = await h.read('council-advise-own')
    expect(own.map((r) => r.attributes['vinaya.work.ref'])).toEqual(['7', '7', '7'])
  })

  const unasked: [string, string, Parameters<typeof adviseHarness>[0], (h: Logged) => void][] = [
    [
      'with no setting',
      'not_set',
      {},
      (h) => {
        h.deps.trustedConfig = () => null
      }
    ],
    [
      'with a setting that cannot be read',
      'setting_unreadable',
      {},
      (h) => {
        h.deps.trustedConfig = () => {
          throw new Error('no forge')
        }
      }
    ],
    ['for a question only a person answers', 'person_only', { pause: held({}, ['widen_surface']) }, () => {}],
    [
      'with the computer paused',
      'computer_paused',
      {},
      (h) => {
        h.deps.pause = () => ({ kind: 'paused', pausedBy: 'Ada', pausedAt: ago(1) })
      }
    ],
    [
      'with a brief that cannot be read',
      'facts_unreadable',
      {},
      (h) => {
        h.deps.taskFacts = () => {
          throw new Error('no brief')
        }
      }
    ],
    ['at a head that is no commit', 'facts_unreadable', { pause: held({ head: 'f'.repeat(40) }) }, () => {}],
    [
      'with the limit reached before the kept file',
      'limit',
      { setting: { perDay: 1 } },
      (h) => keptElsewhere(h.runtimeDir)
    ],
    [
      'with the limit reached by a second command at the same moment',
      'limit',
      { setting: { perDay: 1 } },
      (h) => {
        const facts_ = h.deps.taskFacts
        h.deps.taskFacts = (task, pr) => {
          keptElsewhere(h.runtimeDir)
          return facts_(task, pr)
        }
      }
    ]
  ]
  for (const [name, code, options, arrange] of unasked) {
    test(`not asked ${name}: one record, \`${code}\``, async () => {
      const h = await loggedAdvise(options)
      arrange(h)
      await h.ask()
      expect(h.asked).toEqual([])
      expect((await h.read()).map(said)).toEqual([['not_asked', null, code]] as never)
    })
  }

  test('a second ask, and a task without a question, write nothing', async () => {
    const h = await loggedAdvise()
    await h.ask()
    const before = (await h.read()).length
    await h.ask()
    expect(await h.read()).toHaveLength(before)
    for (const pause of [null, { ...held(), acceptedResult: undefined }]) {
      const none = await loggedAdvise({ pause })
      await none.ask()
      expect(await none.read()).toEqual([])
    }
  })

  test('no line of the Log folder holds a word of the question, ruling, check, a path or an error', async () => {
    const pause = held()
    const marked: PauseState = {
      ...pause,
      acceptedResult: { ...(pause.acceptedResult as object), question: 'MARKQUESTION', summary: 'MARKSUMMARY' } as never
    }
    const advice = ruled({ ruling: 'MARKRULING', changedFiles: ['MARKPATH.ts'] })
    const h = await loggedAdvise({ pause: marked, advice })
    h.deps.adviseLauncher = async (session) =>
      facts({
        raw:
          session.role === 'council-advisor'
            ? advice
            : { judgement: { schemaVersion: 1, verdict: 'wrong', reason: 'MARKCHECK', citations: [CITED] } }
      })
    await h.ask()
    writePauseState(h.runtimeDir, held({ round: 2, escalationId: `7-2-${commit}` }))
    h.deps.adviseLauncher = async () => {
      throw new Error('MARKERROR')
    }
    await h.ask()
    writePauseState(h.runtimeDir, held({ round: 3, escalationId: `7-3-${commit}` }))
    h.deps.taskFacts = () => {
      throw new Error('MARKFACTS')
    }
    await h.ask()
    const lines = await h.everyLine()
    expect(lines).toContain('vinaya.advice.checked')
    expect(lines).toContain('facts_unreadable')
    expect(lines).not.toMatch(/MARK/)
  })

  test('with a Log folder that cannot be written, all it prints, keeps and returns is as with recording off', async () => {
    const seen = async (folder: 'blocked' | 'off') => {
      const h = await loggedAdvise({}, { folder })
      const code = await h.ask()
      const advisor = join(h.runtimeDir, 'advisor')
      const own = (text: string): string => text.replaceAll(h.runtimeDir, '<runtime>')
      return {
        code,
        out: own(h.out.join('')),
        err: h.err.join(''),
        kept: readdirSync(advisor)
          .sort()
          .map((name) => [name, own(readFileSync(join(advisor, name), 'utf8'))]),
        pause: h.bytes()
      }
    }
    const off = await seen('off')
    expect(off.code).toBe(0)
    expect(await seen('blocked')).toEqual(off)
  })

  test('a session held open past the quiet time leaves no sign of life of the run', async () => {
    let clock = Date.now()
    const pending = new Set<{ fn: () => void; at: number }>()
    const timers: Timers = {
      now: () => clock,
      setTimeout: (fn, ms) => {
        const timer = { fn, at: clock + ms }
        pending.add(timer)
        return timer
      },
      clearTimeout: (timer) => void pending.delete(timer as { fn: () => void; at: number })
    }
    const h = await loggedAdvise({}, { timers })
    const answer = h.deps.adviseLauncher!
    h.deps.adviseLauncher = async (session) => {
      clock += 10 * 60 * 1000
      for (const timer of [...pending].filter((t) => t.at <= clock)) {
        pending.delete(timer)
        timer.fn()
      }
      return answer(session)
    }
    await h.ask()
    const names = (await h.read()).map((r) => r.name)
    expect(names).toEqual(['vinaya.advice.asked', 'vinaya.advice.answered', 'vinaya.advice.checked'])
    expect(await h.everyLine()).not.toContain('vinaya.run.')
  })
})

describe('council advise records through the process’s own Log', () => {
  const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))
  const source = (path: string): string => JSON.stringify(join(REPO_ROOT, path))

  /**
   * Asks one question in a process whose home and runtime folder are its own, with a stored escalation record and no
   * stand-in for the Log. `blocked` puts a file where the local copy's folder belongs.
   */
  const askInAProcess = (blocked: boolean) => {
    const base = join(root, `live-${counter++}`)
    const runtimeDir = join(base, 'runtime')
    mkdirSync(runtimeDir, { recursive: true })
    if (blocked) writeFileSync(join(base, '.vinaya'), '')
    const script = join(base, 'ask.ts')
    writeFileSync(
      script,
      `
        import { adviseQuestion } from ${source('harness/processes/vinaya-strict/tools/council/advise.ts')}
        import { controlStoreRoot } from ${source('harness/kernel/effects/effects.ts')}
        import { acquireOwnership, defaultControlStoreDeps, writeEscalation } from ${source('harness/kernel/connectors/checkpoint/control-store/local.ts')}
        import { runRecorder } from ${source('harness/kernel/log/run-recorder.ts')}
        const pause = ${JSON.stringify(held())}
        const deps = defaultControlStoreDeps(controlStoreRoot)
        const owned = acquireOwnership(deps, 7, 'test')
        writeEscalation(deps, 7, owned.epoch, {
          escalationId: pause.escalationId, round: 1, head: pause.head, branch: pause.branch, pr: null,
          runId: 'the-paused-run', pid: 1, host: 'h', reason: 'escalation', attemptedRecovery: 'none',
          requestedDecision: 'ruling', recipient: 'principal', briefHash: null, objectivesVersion: null,
          rulingOrdinal: 0, policyDigest: 'p', recordedAt: '2026-12-22T00:00:00.000Z'
        })
        const result = await adviseQuestion(
          {
            pause,
            setting: () => (${JSON.stringify(ADVISOR)}),
            hostPaused: () => null,
            taskFacts: () => ({ brief: 'the brief', rulings: [], surface: { in: ['*'], out: [] } }),
            readRun: () => [],
            readRefusals: () => [],
            repoRoot: () => ${JSON.stringify(repo)},
            runtimeDir: ${JSON.stringify(runtimeDir)},
            processes: { self: () => ({ pid: 1, startedAt: null }), alive: () => false },
            now: () => new Date(),
            timeoutMs: 1000
          },
          async (session) => ({
            cancelled: false, terminal: 'success', errors: [], hasResult: true, sessionId: 's',
            raw: session.role === 'council-advisor' ? ${JSON.stringify(ruled())} : ${JSON.stringify(judged_('holds'))}
          })
        )
        await runRecorder().drain()
        process.stdout.write(result.kind === 'asked' ? result.record.outcome.kind : result.kind)
      `
    )
    const inherited = Object.entries(process.env).filter(
      ([key]) => !key.startsWith('VINAYA_') && key !== 'GITHUB_ACTIONS'
    )
    const child = Bun.spawnSync([process.execPath, script], {
      cwd: base,
      env: {
        ...Object.fromEntries(inherited),
        HOME: base,
        VINAYA_REPO: 'example/test',
        VINAYA_RUNTIME_DIR: runtimeDir
      },
      timeout: 18_000,
      killSignal: 'SIGKILL'
    })
    const lines = (readdirSync(base, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.logs.jsonl') && file.includes('the-paused-run~'))
      .flatMap((file) => readFileSync(join(base, file), 'utf8').trim().split('\n'))
    const names = lines
      .flatMap((line) => JSON.parse(line).resourceLogs)
      .flatMap((resource) => resource.scopeLogs)
      .flatMap((scope) => scope.logRecords)
      .map((record) => record.eventName)
    return { status: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString(), names }
  }

  test('the records stand under the run the stored escalation record names', () => {
    const asked = askInAProcess(false)
    expect(asked.status, asked.stderr).toBe(0)
    expect(asked.stdout).toBe('ruling')
    expect(asked.names).toEqual(['asked', 'answered', 'checked'].map((what) => `vinaya.advice.${what}`))
  })

  test('with a Log folder that cannot be written the question ends the same, with at most warnings', () => {
    const asked = askInAProcess(true)
    expect(asked.status, asked.stderr).toBe(0)
    expect(asked.stdout).toBe('ruling')
    expect(asked.names).toEqual([])
    for (const line of asked.stderr.split('\n').filter((l) => l !== '')) expect(line).toStartWith('vinaya: ')
  })
})

/** The kept file of another question, started now: what the daily limit counts. */
function keptElsewhere(runtimeDir: string): void {
  mkdirSync(join(runtimeDir, 'advisor'), { recursive: true })
  writeFileSync(
    join(runtimeDir, 'advisor', 'another.json'),
    JSON.stringify({
      schemaVersion: 1,
      escalationId: 'another',
      task: 8,
      round: 1,
      head: commit,
      question: 'digest',
      startedAt: new Date(NOW).toISOString(),
      state: 'done',
      outcome: null
    })
  )
}
