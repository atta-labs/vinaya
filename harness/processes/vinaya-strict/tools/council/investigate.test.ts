import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import type { Finding, FindingsCoverage } from '@harness/kernel/telemetry/findings/findings'
import type { RefusalReceipt } from '../../executing/developer/developer-turn-result'
import type { ReadOnlySessionFacts } from '../read-only-session/session'
import { COMMITS_FILE, MESSAGES_FOLDER, RUNS_FILE, SINCE_FOLDER } from './handed'
import {
  type InvestigationLauncher,
  type InvestigationRequest,
  type InvestigationSession,
  investigateFinding,
  newestRuns,
  recordIdOf,
  RECORDS_FOLDER
} from './investigate'
import { listProposalIds, proposalsFolder, readProposal } from './store'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'council-inv-'))
  dirs.push(d)
  return d
}

let repo = ''
let commit = ''
afterAll(() => rmSync(repo, { recursive: true, force: true }))
beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'council-repo-'))
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      {
        encoding: 'utf8'
      }
    ).trim()
  git('init', '-q')
  writeFileSync(join(repo, 'a.ts'), 'one\ntwo\nthree\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  commit = git('rev-parse', 'HEAD')
})

const finding = { kind: 'pause', key: 'pause:x:y', count: 5, runIds: ['r1', 'r2', 'r3'] } as unknown as Finding
const coverage = { runsRead: 3, runsKept: 3, firstStart: null, lastStart: null, unknown: {} } as FindingsCoverage

const rec = (spanId: string, eventId: string | null = null): OtelRecord =>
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

const answer = (over: object = {}) => ({
  investigation: {
    schemaVersion: 1,
    established: true,
    cause: 'cause',
    kind: 'team-tuning',
    change: { type: 'instructions', description: 'edit' },
    expectedEffect: 'less',
    missingEvidence: null,
    against: ['counter'],
    citations: [
      { kind: 'record', runId: 'r1', recordId: 'e1', path: null, lineStart: null, lineEnd: null, shows: 'a record' },
      { kind: 'code', runId: null, recordId: null, path: 'a.ts', lineStart: 1, lineEnd: 3, shows: 'a line' }
    ],
    ...over
  }
})

function setup(launch: InvestigationLauncher, over: Partial<InvestigationRequest> = {}) {
  const runtimeDir = tmp()
  const request: InvestigationRequest = {
    finding,
    coverage,
    runs: [
      { runId: 'r1', startedAt: '2026-12-03T00:00:00Z' },
      { runId: 'r2', startedAt: '2026-12-02T00:00:00Z' },
      { runId: 'r3', startedAt: '2026-12-01T00:00:00Z' }
    ],
    readRun: (id) => [rec(`span-${id}`, 'e1'), rec(`span-${id}-b`)],
    keptRuns: [],
    readRefusals: () => [],
    readCommits: () => ({ commits: [], shallow: false }),
    repoRoot: repo,
    commit,
    runtimeDir,
    agent: 'codex',
    runLimit: 5,
    timeoutMs: 1000,
    scratchParent: tmp(),
    now: () => new Date('2026-12-23T01:02:03.004Z'),
    ...over
  }
  return { request, runtimeDir, run: () => investigateFinding(request, launch) }
}

describe('investigateFinding', () => {
  test('stores an established cause with real citations and reads it back whole', async () => {
    let session: InvestigationSession | undefined
    const { run, runtimeDir } = setup(
      async (s) => {
        session = s
        return facts({ raw: answer() })
      },
      { model: 'm-1' }
    )
    const out = await run()
    expect(out.kind).toBe('proposal')
    if (out.kind !== 'proposal') return
    const stored = readProposal(runtimeDir, out.proposal.id)
    expect(stored).toEqual(out.proposal)
    expect(stored.finding).toEqual(finding)
    expect(stored.coverage).toEqual(coverage)
    expect(stored.runs.behind).toBe(3)
    expect(stored.runs.read.map((r) => r.runId)).toEqual(['r1', 'r2', 'r3'])
    expect(stored.agent).toBe('codex')
    expect(stored.model).toBe('m-1')
    expect(stored.commit).toBe(commit)
    expect(stored.date).toBe('2026-12-23T01:02:03.004Z')
    expect(stored.established).toBe(true)
    expect(stored.against).toEqual(['counter'])
    expect(session?.prompt).toContain('A high count is never a proof of a cause')
    expect(session?.prompt).not.toContain('span-r1')
  })

  test('hands over the records once, as read-only files beside the code, and removes the copy afterwards', async () => {
    let staged = ''
    let seen: string[] = []
    const { run } = setup(
      async (s) => {
        staged = s.stagedDir
        seen = readdirSync(join(s.stagedDir, RECORDS_FOLDER))
        const file = readFileSync(join(s.stagedDir, RECORDS_FOLDER, seen[0] as string), 'utf8')
          .trim()
          .split('\n')
        expect(file.map((l) => (JSON.parse(l) as { id: string }).id)).toEqual(['e1', 'span-r1-b'])
        expect(existsSync(join(s.stagedDir, 'a.ts'))).toBe(true)
        expect(() => writeFileSync(join(s.stagedDir, RECORDS_FOLDER, seen[0] as string), 'x')).toThrow()
        return facts({ raw: answer() })
      },
      { readRun: (id) => [rec(`span-${id}`, 'e1'), rec(`span-${id}`, 'e1'), rec(`span-${id}-b`)] }
    )
    await run()
    expect(seen).toHaveLength(3)
    expect(existsSync(staged)).toBe(false)
  })

  test('a cause not established is stored without a change', async () => {
    const { run, runtimeDir } = setup(async () =>
      facts({
        raw: answer({
          established: false,
          cause: null,
          kind: null,
          change: null,
          expectedEffect: null,
          missingEvidence: 'the round log',
          citations: []
        })
      })
    )
    const out = await run()
    expect(out.kind).toBe('proposal')
    if (out.kind === 'proposal') {
      expect(readProposal(runtimeDir, out.proposal.id).change).toBeNull()
      expect(out.proposal.missingEvidence).toBe('the round log')
    }
  })

  const badCitations: [string, object][] = [
    [
      'a run not handed over',
      { kind: 'record', runId: 'r9', recordId: 'e1', path: null, lineStart: null, lineEnd: null }
    ],
    [
      'a record not handed over',
      { kind: 'record', runId: 'r1', recordId: 'zz', path: null, lineStart: null, lineEnd: null }
    ],
    ['a missing file', { kind: 'code', runId: null, recordId: null, path: 'none.ts', lineStart: 1, lineEnd: 1 }],
    ['a range past the end', { kind: 'code', runId: null, recordId: null, path: 'a.ts', lineStart: 1, lineEnd: 4 }],
    ...[
      `${RECORDS_FOLDER}/01-r1.jsonl`,
      `${MESSAGES_FOLDER}/01-r1.txt`,
      RUNS_FILE,
      COMMITS_FILE,
      `${SINCE_FOLDER.toUpperCase()}/runs.txt`
    ].map((path): [string, object] => [
      `the handed file ${path} cited as code`,
      { kind: 'code', runId: null, recordId: null, path, lineStart: 1, lineEnd: 1 }
    ])
  ]
  for (const [name, citation] of badCitations) {
    test(`refuses ${name} and stores nothing`, async () => {
      const { run, runtimeDir } = setup(async () =>
        facts({ raw: answer({ citations: [{ ...citation, shows: 'x' }] }) })
      )
      const out = await run()
      expect(out.kind).toBe('none')
      if (out.kind === 'none') expect(out.reason).toBe('unverified')
      expect(existsSync(proposalsFolder(runtimeDir))).toBe(false)
    })
  }

  test('refuses an established cause with no citation and a change with no established cause', async () => {
    for (const over of [
      { citations: [] },
      { established: false, missingEvidence: 'm', kind: null, expectedEffect: null }
    ]) {
      const { run, runtimeDir } = setup(async () => facts({ raw: answer(over) }))
      const out = await run()
      expect(out.kind === 'none' && out.reason).toBe('incoherent')
      expect(listProposalIds(runtimeDir)).toEqual([])
    }
  })

  const ended: [string, Partial<ReadOnlySessionFacts>, string][] = [
    ['times out', { timedOut: true, hasResult: false }, 'timed_out'],
    ['is cancelled', { cancelled: true, hasResult: false }, 'cancelled'],
    ['returns no answer', { hasResult: false }, 'missing'],
    ['fails', { hasResult: false, terminal: 'error', errors: ['boom'] }, 'provider_error'],
    ['exhausts its context', { hasResult: false, errors: ['prompt is too long'] }, 'context_exhausted'],
    ['continues an earlier session', { resumed: true }, 'resumed'],
    ['returns a value of no shape', { raw: { nope: 1 } }, 'malformed']
  ]
  for (const [name, over, reason] of ended) {
    test(`a session that ${name} stores nothing and names ${reason}`, async () => {
      const { run, runtimeDir } = setup(async () => facts({ raw: answer(), ...over }))
      const out = await run()
      expect(out.kind).toBe('none')
      if (out.kind === 'none') expect(String(out.reason)).toBe(reason)
      expect(listProposalIds(runtimeDir)).toEqual([])
    })
  }

  test('a launcher that throws stores nothing', async () => {
    const { run } = setup(async () => {
      throw new Error('spawn failed')
    })
    const out = await run()
    expect(out.kind === 'none' && out.reason).toBe('provider_error')
  })

  test('a request to resume starts no session', async () => {
    let started = false
    const { run } = setup(
      async () => {
        started = true
        return facts({ raw: answer() })
      },
      { resume: 'abc' }
    )
    const out = await run()
    expect(out.kind === 'none' && out.reason).toBe('resumed')
    expect(started).toBe(false)
  })

  test('more runs than the limit hand over the newest, and the proposal states both numbers', async () => {
    const read: string[] = []
    const { run } = setup(async () => facts({ raw: answer() }), {
      runLimit: 2,
      readRun: (id) => {
        read.push(id)
        return [rec(`s-${id}`, 'e1')]
      }
    })
    const out = await run()
    expect(read).toEqual(['r1', 'r2'])
    expect(out.kind).toBe('proposal')
    if (out.kind === 'proposal') {
      expect(out.proposal.runs.behind).toBe(3)
      expect(out.proposal.runs.read.map((r) => r.runId)).toEqual(['r1', 'r2'])
    }
  })

  test('no readable record starts no session and says so', async () => {
    let started = false
    const { run, runtimeDir } = setup(
      async () => {
        started = true
        return facts({ raw: answer() })
      },
      {
        readRun: (id) => {
          if (id === 'r2') throw new Error('unreachable')
          return []
        }
      }
    )
    const out = await run()
    expect(started).toBe(false)
    expect(out.kind === 'none' && out.reason).toBe('no_records')
    if (out.kind === 'none') expect(out.detail).toContain('no record')
    expect(listProposalIds(runtimeDir)).toEqual([])
  })

  test('an unreadable run among readable ones is listed as unreadable', async () => {
    const { run } = setup(async () => facts({ raw: answer() }), {
      readRun: (id) => (id === 'r2' ? [] : [rec(`s-${id}`, 'e1')])
    })
    const out = await run()
    expect(out.kind === 'proposal' && out.proposal.runs.unreadable).toEqual(['r2'])
  })

  test('one finding investigated twice gives two files', async () => {
    const first = setup(async () => facts({ raw: answer() }))
    await first.run()
    await investigateFinding({ ...first.request }, async () => facts({ raw: answer() }))
    expect(listProposalIds(first.runtimeDir)).toHaveLength(2)
  })
})

describe('what is handed beside the records', () => {
  const checkFinding = {
    kind: 'check-refusal',
    key: 'check-refusal:no-push:branch protected',
    count: 5,
    detail: '5 refusal(s) by no-push for reason branch protected in 3 run(s)',
    runIds: ['r1', 'r2', 'r3']
  } as unknown as Finding

  const refused = (id: string, runId: string | undefined, check: string, message?: string): RefusalReceipt => ({
    id,
    kind: 'tool_refusal',
    tool: 'publish_changes',
    check,
    round: 1,
    ...(runId === undefined ? {} : { runId }),
    ...(message === undefined ? {} : { message })
  })

  const staged = async (over: Partial<InvestigationRequest>) => {
    const files: Record<string, string> = {}
    let prompt = ''
    const { run } = setup(async (s) => {
      prompt = s.prompt
      for (const folder of [MESSAGES_FOLDER, SINCE_FOLDER])
        for (const name of readdirSync(join(s.stagedDir, folder)))
          files[`${folder}/${name}`] = readFileSync(join(s.stagedDir, folder, name), 'utf8')
      return facts({ raw: answer() })
    }, over)
    expect((await run()).kind).toBe('proposal')
    return { files, prompt }
  }

  test('holds the messages, each run version, the later runs and the commits', async () => {
    const since: [string, string][] = []
    const runs = [
      { runId: 'r1', startedAt: '2026-12-03T00:00:00Z', processVersion: '0.5.2' },
      { runId: 'r2', startedAt: '2026-12-02T00:00:00Z', processVersion: '0.5.1' },
      { runId: 'r3', startedAt: '2026-12-01T00:00:00Z', processVersion: null }
    ]
    const { files, prompt } = await staged({
      finding: checkFinding,
      runs,
      keptRuns: [
        ...runs,
        { runId: 'l1', startedAt: '2026-12-04T00:00:00Z', processVersion: '0.5.3' },
        { runId: 'l2', startedAt: '2026-12-05T00:00:00Z', processVersion: '0.5.3' },
        { runId: 'l3', startedAt: '2026-12-06T00:00:00Z', processVersion: null }
      ],
      readRefusals: () => [
        refused('1', 'r1', 'no-push', 'own check message'),
        refused('2', 'r1', 'commit-header', 'another check message'),
        refused('3', 'r2', 'no-push'),
        refused('4', undefined, 'no-push', 'a line of no run')
      ],
      readCommits: (at, head) => {
        since.push([at, head])
        return {
          commits: [{ id: 'abc123', date: '2026-12-10T00:00:00Z', subject: 'Fix the push', files: ['a.ts', 'b.ts'] }],
          shallow: false
        }
      }
    })
    const first = files[`${MESSAGES_FOLDER}/01-r1.txt`] as string
    expect(first.indexOf('own check message')).toBeGreaterThan(0)
    expect(first.indexOf('own check message')).toBeLessThan(first.indexOf('another check message'))
    expect(files[`${MESSAGES_FOLDER}/02-r2.txt`]).toContain('No message was kept for 1 refusal(s)')
    expect(files[`${MESSAGES_FOLDER}/03-r3.txt`]).toContain('No message was kept for this run.')
    expect(JSON.stringify(files)).not.toContain('a line of no run')

    const versions = files[RUNS_FILE] as string
    expect(versions).toContain('run "r1", started 2026-12-03T00:00:00Z, process version 0.5.2')
    expect(versions).toContain('run "r3", started 2026-12-01T00:00:00Z, process version unknown')
    expect(versions).toContain("after the finding's newest run (started 2026-12-03T00:00:00Z): 3.")
    expect(versions).toContain('- 0.5.3: 2 run(s)')
    expect(versions).toContain('- unknown: 1 run(s)')

    expect(since).toEqual([['2026-12-03T00:00:00Z', commit]])
    const commits = files[COMMITS_FILE] as string
    expect(commits).toContain(`first-parent history of ${commit}`)
    expect(commits).toContain('may be behind the default branch')
    expect(commits).toContain('2026-12-10T00:00:00Z abc123 Fix the push\n  a.ts\n  b.ts')

    expect(prompt).toContain('private to this machine: do not quote it in your answer')
    expect(prompt).toContain('process version 0.5.2')
    expect(prompt).not.toContain('own check message')
  })

  test('at most 40 messages of a run, those of the finding check first', async () => {
    const { files } = await staged({
      finding: checkFinding,
      readRefusals: () => [
        refused('own', 'r1', 'no-push', 'the oldest, and own'),
        ...Array.from({ length: 45 }, (_, i) => refused(`o${i}`, 'r1', 'other', `other message ${i}.`))
      ]
    })
    const text = files[`${MESSAGES_FOLDER}/01-r1.txt`] as string
    expect(text.match(/^--- refusal /gm)).toHaveLength(40)
    expect(text).toContain('the oldest, and own')
    expect(text).toContain('6 more message(s) are left out')
    expect(text).toContain('other message 44.')
    expect(text).not.toContain('other message 5.')
  })

  test('an unreadable history, unreadable messages and too many commits are said', async () => {
    const unreadable = await staged({
      readRefusals: () => {
        throw new Error('no folder')
      },
      readCommits: () => {
        throw new Error('no git')
      }
    })
    expect(unreadable.files[COMMITS_FILE]).toContain('The commits could not be read')
    expect(unreadable.files[`${MESSAGES_FOLDER}/01-r1.txt`]).toContain('The kept messages could not be read.')

    const many = await staged({
      readCommits: () => ({
        commits: Array.from({ length: 201 }, (_, i) => ({ id: `c${i}.`, date: 'd', subject: 's', files: [] })),
        shallow: false
      })
    })
    expect(many.files[COMMITS_FILE]).toContain('There are too many to list: only the newest 200 follow')
    expect(many.files[COMMITS_FILE]).toContain('c199.')
    expect(many.files[COMMITS_FILE]).not.toContain('c200.')

    const unknownStart = await staged({ runs: [{ runId: 'r1', startedAt: null }] })
    expect(unknownStart.files[COMMITS_FILE]).toContain('are unknown')
    expect(unknownStart.files[RUNS_FILE]).toContain('unknown, because no run behind the finding records its start')
  })

  const secret = 'the hook refused the push because the zebra ledger of this machine was locked by another writer twice'
  const withMessage = { readRefusals: () => [refused('1', 'r1', 'no-push', secret)] }
  // The same words with other white space between them, and short of the whole message.
  const quoted = secret.slice(4, 90).replaceAll(' ', '\n  ')

  const repeats: [string, object][] = [
    ['the cause', { cause: `It says: ${quoted}` }],
    ['what speaks against', { against: [quoted] }],
    ['what a citation shows', { citations: [{ ...answer().investigation.citations[1], shows: quoted }] }],
    // The other checks name what the answer said, so the repeat is judged before them.
    ['a cited path', { citations: [{ ...answer().investigation.citations[1], path: secret.slice(0, 85) }] }]
  ]
  for (const [where, over] of repeats) {
    test(`an answer that repeats a message in ${where} is refused and nothing is stored`, async () => {
      const { run, runtimeDir } = setup(async () => facts({ raw: answer(over) }), withMessage)
      const out = await run()
      expect(out.kind === 'none' && out.reason).toBe('repeats_message')
      expect(JSON.stringify(out)).not.toContain('zebra')
      expect(existsSync(proposalsFolder(runtimeDir))).toBe(false)
    })
  }

  test('a piece shorter than the limit, words of the finding and lines of the code may repeat', async () => {
    const short = setup(async () => facts({ raw: answer({ cause: secret.slice(0, 79) }) }), withMessage)
    expect((await short.run()).kind).toBe('proposal')

    const said = setup(async () => facts({ raw: answer({ cause: secret }) }), {
      ...withMessage,
      finding: { ...finding, detail: secret }
    })
    expect((await said.run()).kind).toBe('proposal')

    const line = 'export const theLineOfTheCodeThatTheGateQuotes = { aRatherLongName: true, another: "value here" }'
    const root = tmp()
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
        { encoding: 'utf8' }
      ).trim()
    git('init', '-q')
    writeFileSync(join(root, 'a.ts'), `one\n  ${line}\nthree\n`)
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    const code = setup(async () => facts({ raw: answer({ cause: `The line is ${line}` }) }), {
      repoRoot: root,
      commit: git('rev-parse', 'HEAD'),
      readRefusals: () => [refused('1', 'r1', 'no-push', `refused at ${line}`)]
    })
    expect((await code.run()).kind).toBe('proposal')
  })

  test("a session's error text that repeats a message is withheld", async () => {
    const { run } = setup(async () => facts({ hasResult: false, terminal: 'error', errors: [secret] }), withMessage)
    const out = await run()
    expect(out.kind === 'none' && out.reason).toBe('provider_error')
    expect(JSON.stringify(out)).not.toContain('zebra')
  })
})

describe('the runs and records', () => {
  test('the newest come first, a run with an unknown start last', () => {
    const runs = [
      { runId: 'b', startedAt: null },
      { runId: 'a', startedAt: '2026-12-01T00:00:00Z' },
      { runId: 'c', startedAt: '2026-12-05T00:00:00Z' },
      { runId: 'a', startedAt: '2026-12-01T00:00:00Z' }
    ]
    expect(newestRuns(runs, 10).map((r) => r.runId)).toEqual(['c', 'a', 'b'])
    expect(newestRuns(runs, 1).map((r) => r.runId)).toEqual(['c'])
  })
  test('a record with no event id is named by its span id', () => {
    expect(recordIdOf(rec('sp', null))).toBe('sp')
    expect(recordIdOf(rec('sp', 'ev'))).toBe('ev')
  })
})
