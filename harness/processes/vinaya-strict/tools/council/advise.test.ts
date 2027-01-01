import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import type { PauseState } from '../../loops/dev-review/driver/pause-resume'
import type { ReadOnlySessionFacts } from '../read-only-session/session'
import {
  type AdviceRecord,
  adviceFolder,
  type AdviseRequest,
  type AdviseSession,
  adviseQuestion,
  type AdvisorSetting,
  BRIEF_FILE,
  engineAdviseLauncher,
  judgeAdvice,
  listAdvice,
  QUESTION_FILE,
  readKeptAdvice,
  RECORD_STATE_FILE,
  RULINGS_FILE,
  renderAdvice,
  rulingFilePath
} from './advise'
import { RECORDS_FOLDER } from './investigate'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) {
    // A session that never ended leaves its read-only copy.
    spawnSync('chmod', ['-R', 'u+w', d])
    rmSync(d, { recursive: true, force: true })
  }
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'council-advise-'))
  dirs.push(d)
  return d
}

let repo = ''
let head = ''
afterAll(() => rmSync(repo, { recursive: true, force: true }))
beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'council-advise-repo-'))
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8' }
    ).trim()
  git('init', '-q')
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'src', 'a.ts'), 'one\ntwo\nthree\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  head = git('rev-parse', 'HEAD')
  // Not committed: the copy must not hold it.
  writeFileSync(join(repo, 'src', 'uncommitted.ts'), 'later\n')
})

const QUESTION =
  'Which of the two names should the helper in src take, given that the brief names neither of them at all?'
const MESSAGE = 'the zebra hook refused the push because the branch is protected here and nowhere else, rebase it'

const pauseOf = (over: Partial<PauseState> = {}, question = QUESTION): PauseState => {
  const base = {
    task: 7,
    round: 1,
    head,
    branch: 'task/x/1',
    prNumber: null,
    reason: 'escalation' as const,
    pausedAt: '2026-12-30T00:00:00.000Z',
    escalationId: `7-1-${head}`,
    ...over
  }
  return {
    ...base,
    acceptedResult: {
      status: 'needs_ruling',
      task: base.task,
      round: base.round,
      head: base.head,
      ...(base.escalationId === undefined ? {} : { escalationId: base.escalationId }),
      question,
      decisions: ['proceed_as_briefed', 'amend_brief'],
      summary: 'a name is missing'
    }
  }
}

const citation = (over: object = {}) => ({
  kind: 'code',
  runId: null,
  recordId: null,
  path: 'src/a.ts',
  lineStart: 1,
  lineEnd: 2,
  shows: 'the helper',
  ...over
})

const advice = (over: object = {}) => ({
  advice: {
    schemaVersion: 1,
    ruling: 'Name the helper `pick`.',
    personDecides: null,
    changedFiles: ['src/a.ts'],
    citations: [citation()],
    ...over
  }
})

const judgement = (over: object = {}) => ({
  judgement: { schemaVersion: 1, verdict: 'holds', reason: 'the code shows it', citations: [citation()], ...over }
})

const facts = (over: Partial<ReadOnlySessionFacts> = {}): ReadOnlySessionFacts => ({
  cancelled: false,
  terminal: 'success',
  errors: [],
  hasResult: true,
  raw: null,
  sessionId: 's',
  ...over
})

type Answer = Partial<ReadOnlySessionFacts> | Error

/** One record as the Log would take it, with which of the four it is. */
type Written = { what: string } & Record<string, unknown>

interface Setup {
  request: AdviseRequest
  sessions: AdviseSession[]
  written: Written[]
  ask: () => ReturnType<typeof adviseQuestion>
  outcome: () => Promise<AdviceRecord['outcome']>
}

function setup(
  options: {
    advisor?: Answer
    checker?: Answer
    setting?: Partial<AdvisorSetting>
    request?: Partial<AdviseRequest>
    onSession?: (session: AdviseSession) => void
    words?: string
    refusal?: string
  } = {}
): Setup {
  const runtimeDir = tmp()
  mkdirSync(join(runtimeDir, 'run-words'))
  writeFileSync(
    join(runtimeDir, 'run-words', '7.jsonl'),
    `${JSON.stringify({ id: 'x', runId: 'r-old', round: 1, time: '2026-12-29T00:00:00.000Z', type: 'stop', kind: 'escalation' })}\n${JSON.stringify({ id: 'y', runId: 'r1', round: 1, time: '2026-12-30T00:00:00.000Z', type: 'stop', kind: 'escalation', text: options.words ?? MESSAGE })}\n`
  )
  const sessions: AdviseSession[] = []
  const written: Written[] = []
  const write = (what: string) => (record: object) => void written.push({ what, ...record })
  const request: AdviseRequest = {
    log: {
      asked: write('asked'),
      notAsked: write('not_asked'),
      answered: write('answered'),
      checked: write('checked'),
      decided: write('decided'),
      runOf: () => undefined
    },
    pause: pauseOf(),
    setting: () => ({ agent: 'claude', model: 'm-1', checkerModel: 'm-2', perDay: 5, ...options.setting }),
    hostPaused: () => null,
    taskFacts: () => ({
      brief: 'Objective: add a helper in src.\n',
      rulings: ['Keep the helper small.'],
      surface: { in: ['src'], out: ['docs'] }
    }),
    readRun: (runId) =>
      [{ spanId: `span-${runId}`, eventId: 'e1', attributes: {}, name: 'n' }] as unknown as OtelRecord[],
    readRefusals: () => [],
    repoRoot: () => repo,
    runtimeDir,
    processes: { self: () => ({ pid: 1, startedAt: null }), alive: () => false },
    now: () => new Date('2026-12-31T00:00:00.000Z'),
    timeoutMs: 1000,
    scratchParent: tmp(),
    ...options.request
  }
  const launch = async (session: AdviseSession) => {
    sessions.push(session)
    options.onSession?.(session)
    const given = session.role === 'council-advisor' ? options.advisor : options.checker
    if (given instanceof Error) throw given
    return facts({ raw: session.role === 'council-advisor' ? advice() : judgement(), ...given })
  }
  const ask = () => adviseQuestion(request, launch)
  return {
    request,
    sessions,
    written,
    ask,
    outcome: async () => {
      const result = await ask()
      if (result.kind === 'not_asked') throw new Error(result.why)
      return result.record.outcome
    }
  }
}

describe('a question is asked once (O1)', () => {
  test('a second ask starts no session and gives the kept outcome', async () => {
    const s = setup()
    const first = await s.ask()
    const second = await s.ask()
    expect(s.sessions).toHaveLength(2)
    expect(second.kind).toBe('kept')
    if (first.kind === 'asked' && second.kind === 'kept') expect(second.record).toEqual(first.record)
  })

  test('a command killed after its start leaves the question asked', async () => {
    const s = setup()
    // The process dies inside the first session: the launcher never answers.
    void adviseQuestion(s.request, () => new Promise(() => {}))
    await Bun.sleep(50)
    while (readdirSync(adviceFolder(s.request.runtimeDir)).length === 0) await Bun.sleep(20)
    const again = await s.ask()
    expect(s.sessions).toHaveLength(0)
    expect(again.kind).toBe('kept')
    if (again.kind === 'kept') {
      expect(again.running).toBe(false)
      expect(again.record.outcome).toBeNull()
      expect(renderAdvice(again.record, false)).toContain('No outcome is kept')
    }
  })

  test('a command that still works is said to be working', async () => {
    const s = setup({ request: { processes: { self: () => ({ pid: 1, startedAt: 'then' }), alive: () => true } } })
    void adviseQuestion(s.request, () => new Promise(() => {}))
    await Bun.sleep(50)
    const again = await s.ask()
    expect(again.kind === 'kept' && again.running).toBe(true)
  })

  test('a question of a later pause of the same task is asked anew', async () => {
    const s = setup()
    await s.ask()
    s.request.pause = pauseOf({ round: 2, escalationId: `7-2-${head}` })
    expect((await s.ask()).kind).toBe('asked')
    expect(s.sessions).toHaveLength(4)
  })

  test('with no escalation record, another question at the same head is asked anew', async () => {
    const s = setup({ request: { pause: pauseOf({ escalationId: undefined }) } })
    await s.ask()
    expect((await s.ask()).kind).toBe('kept')
    s.request.pause = pauseOf({ escalationId: undefined }, 'Another question entirely?')
    expect((await s.ask()).kind).toBe('asked')
    expect((await s.ask()).kind).toBe('kept')
  })

  test('a head that is no commit starts no session', async () => {
    const s = setup({ request: { pause: pauseOf({ head: '0'.repeat(40), escalationId: 'e' }) } })
    const result = await s.ask()
    expect(result.kind === 'not_asked' && result.why).toContain('no commit')
    expect(s.sessions).toHaveLength(0)
  })

  test('the limit counts the questions of the last 24 hours', async () => {
    const s = setup({ setting: { perDay: 1 } })
    await s.ask()
    s.request.pause = pauseOf({ round: 2, escalationId: `7-2-${head}` })
    const held = await s.ask()
    expect(held.kind === 'not_asked' && held.why).toContain('limit of 1')
    s.request.now = () => new Date('2027-01-01T00:00:01.000Z')
    expect((await s.ask()).kind).toBe('asked')
  })
})

describe('a kept outcome is read and judged', () => {
  const said = { judgement: 'accepted' as const, name: 'Ada', reason: 'right', date: '2026-12-31T00:00:00.000Z' }
  const nobody = { self: () => ({ pid: 1, startedAt: 'then' }), alive: () => false }

  test('the ruling file is there once the outcome is done, and the question reads back by its pause', async () => {
    const s = setup()
    const result = await s.ask()
    const { runtimeDir } = s.request
    const id = result.kind === 'asked' ? result.id : ''
    expect(readFileSync(rulingFilePath(runtimeDir, id), 'utf8')).toBe('Name the helper `pick`.\n')
    expect(readKeptAdvice(runtimeDir, pauseOf())?.id).toBe(id)
    expect(listAdvice(runtimeDir).outcomes.map((o) => o.id)).toEqual([id])
  })

  test('another question at the same head has its own id, ruling file and judgement', async () => {
    const s = setup({ request: { pause: pauseOf({ escalationId: undefined }) } })
    const first = await s.ask()
    const later = pauseOf({ escalationId: undefined }, 'Another question entirely?')
    s.request.pause = later
    const second = await s.ask()
    if (first.kind !== 'asked' || second.kind !== 'asked') throw new Error('both are to be asked')
    expect(second.id).not.toBe(first.id)
    expect(readKeptAdvice(s.request.runtimeDir, later)?.id).toBe(second.id)
    judgeAdvice(s.request.runtimeDir, second.id, said, nobody)
    const judged = listAdvice(s.request.runtimeDir).outcomes.filter((o) => o.record.judgements !== undefined)
    expect(judged.map((o) => o.id)).toEqual([second.id])
  })

  test('a judgement is refused while the command that asks still works', async () => {
    const alive = { self: () => ({ pid: 1, startedAt: 'then' }), alive: () => true }
    const s = setup({ request: { processes: alive } })
    void adviseQuestion(s.request, () => new Promise(() => {}))
    await Bun.sleep(50)
    const [outcome] = listAdvice(s.request.runtimeDir).outcomes
    expect(() => judgeAdvice(s.request.runtimeDir, outcome?.id ?? '', said, alive)).toThrow('still working')
  })
})

describe('what a session is handed (O2)', () => {
  test('the code of the commit, the brief, the question, the rulings and the records', async () => {
    const seen: Record<string, string> = {}
    let names: string[] = []
    const s = setup({
      onSession: (session) => {
        names = readdirSync(join(session.stagedDir, 'src'))
        for (const path of [BRIEF_FILE, QUESTION_FILE, RULINGS_FILE, RECORD_STATE_FILE, `${RECORDS_FOLDER}/r1.jsonl`])
          seen[`${session.role}:${path}`] = readFileSync(join(session.stagedDir, path), 'utf8')
      }
    })
    await s.ask()
    expect(names).toEqual(['a.ts'])
    for (const role of ['council-advisor', 'council-checker']) {
      expect(seen[`${role}:${BRIEF_FILE}`]).toContain('add a helper')
      expect(seen[`${role}:${QUESTION_FILE}`]).toContain(QUESTION)
      expect(seen[`${role}:${RULINGS_FILE}`]).toContain('Keep the helper small.')
      expect(seen[`${role}:${RECORDS_FOLDER}/r1.jsonl`]).toContain('"id":"e1"')
    }
    expect(s.sessions[0]?.prompt).toContain('committed work only')
    expect(s.sessions[1]?.prompt).toContain('committed work only')
  })

  test('an unreadable record is named as missing and stops nothing', async () => {
    let state = ''
    const s = setup({
      request: {
        readRun: () => {
          throw new Error('unreachable')
        }
      },
      onSession: (session) => {
        state = readFileSync(join(session.stagedDir, RECORD_STATE_FILE), 'utf8')
      }
    })
    expect((await s.outcome())?.kind).toBe('ruling')
    expect(state).toContain('The records of run "r1" are missing')
  })

  test('the launch of both sessions, on both agents, only reads', async () => {
    const login = tmp()
    writeFileSync(join(login, 'auth.json'), '{}')
    const previous = process.env.CODEX_HOME
    process.env.CODEX_HOME = login
    try {
      for (const role of ['council-advisor', 'council-checker'] as const) {
        for (const agent of ['claude-code', 'codex'] as const) {
          const scratch = tmp()
          const stagedDir = tmp()
          const spawnFn = (() => {
            throw new Error('not spawned in this test')
          }) as never
          await engineAdviseLauncher(spawnFn)({
            role,
            agent,
            model: 'm',
            prompt: 'p',
            stagedDir,
            scratch,
            outputSchema: { type: 'object' },
            timeoutMs: 5000
          }).catch(() => undefined)
          const generated = join(scratch, 'generated')
          const run = (tool: string, input: object): string =>
            spawnSync('node', [join(generated, 'hooks', 'pre-tool-use.mjs')], {
              input: JSON.stringify({ tool_name: tool, tool_input: input, cwd: stagedDir }),
              encoding: 'utf8'
            }).stdout
          const denied = (tool: string, input: object) => expect(run(tool, input)).toContain('"deny"')
          if (agent === 'claude-code') {
            const settings = JSON.parse(readFileSync(join(generated, 'role-settings.json'), 'utf8'))
            expect(settings.permissions.allow).toContain('Read')
            for (const tool of ['Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch'])
              expect(settings.permissions.deny).toContain(tool)
            expect(settings.sandbox.network.allowedDomains).toEqual([])
            expect(settings.sandbox.filesystem.allowWrite).toEqual([])
            denied('Bash', { command: 'cat a' })
            denied('Write', { file_path: join(stagedDir, 'x') })
          } else {
            const config = readFileSync(join(generated, 'config.toml'), 'utf8')
            expect(config).toContain('sandbox_mode = "read-only"')
            expect(config).toContain('web_search = "disabled"')
            expect(config).toMatch(/\[features\.network_proxy\.domains\]\n\n/)
            expect(run('Bash', { command: 'cat a' })).not.toContain('"deny"')
            for (const command of [
              'rm a',
              'touch a',
              'echo x > a',
              'node x.js',
              'curl https://example.test',
              'git push'
            ])
              denied('Bash', { command })
            denied('apply_patch', { command: '*** Begin Patch' })
          }
        }
      }
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previous
    }
  })
})

describe('an answer code refuses (O3)', () => {
  const refused: [string, object, string][] = [
    ['both a ruling and a person’s decision', { personDecides: 'no' }, 'incoherent'],
    ['neither', { ruling: null }, 'incoherent'],
    ['no citation', { citations: [] }, 'uncited'],
    ['a line that does not exist', { citations: [citation({ lineEnd: 9 })] }, 'unverified'],
    [
      'a record that was not handed over',
      {
        citations: [
          citation({ kind: 'record', runId: 'r1', recordId: 'zz', path: null, lineStart: null, lineEnd: null })
        ]
      },
      'unverified'
    ],
    ['a changed file outside the Surface', { changedFiles: ['other/b.ts'] }, 'outside_surface'],
    ['a changed file that climbs out', { changedFiles: ['src/../other/b.ts'] }, 'outside_surface'],
    ['an HTML comment', { ruling: 'Do it. <!-- hidden -->' }, 'html_comment'],
    ['80 characters of a kept message', { ruling: `Do this: ${MESSAGE}` }, 'repeats_message']
  ]
  for (const [name, over, reason] of refused) {
    test(name, async () => {
      const s = setup({ advisor: { raw: advice(over) } })
      const outcome = await s.outcome()
      expect(outcome).toMatchObject({ kind: 'refused', reason })
      expect(s.sessions).toHaveLength(1)
      expect(JSON.stringify(outcome)).not.toContain('zebra')
    })
  }

  test('the same 80 characters pass when the question holds them', async () => {
    const s = setup({ words: QUESTION, advisor: { raw: advice({ ruling: `To "${QUESTION}": pick.` }) } })
    expect((await s.outcome())?.kind).toBe('ruling')
  })

  test('a person’s decision with a citation is kept and checked by nobody', async () => {
    const s = setup({
      advisor: { raw: advice({ ruling: null, personDecides: 'it changes the Surface', changedFiles: [] }) }
    })
    expect((await s.outcome())?.kind).toBe('person')
    expect(s.sessions).toHaveLength(1)
  })
})

describe('the check (O4)', () => {
  test('runs on the other agent, for both choices of the first', async () => {
    for (const [chosen, first, second] of [
      ['claude', 'claude-code', 'codex'],
      ['codex', 'codex', 'claude-code']
    ] as const) {
      const s = setup({ setting: { agent: chosen } })
      expect((await s.outcome())?.kind).toBe('ruling')
      expect(s.sessions.map((x) => [x.agent, x.model])).toEqual([
        [first, 'm-1'],
        [second, 'm-2']
      ])
    }
  })

  test('the checker gets the ruling and its citations, not the other words', async () => {
    const s = setup()
    await s.ask()
    expect(s.sessions[1]?.prompt).toContain('Name the helper `pick`.')
    expect(s.sessions[1]?.prompt).toContain('src/a.ts')
    expect(s.sessions[1]?.prompt).not.toContain('personDecides')
  })

  const notHolding: [string, object, string][] = [
    ['holds with no citation', { citations: [] }, 'not_proven'],
    ['holds with only a citation that does not exist', { citations: [citation({ lineEnd: 99 })] }, 'not_proven'],
    ['wrong', { verdict: 'wrong' }, 'wrong'],
    ['not_proven', { verdict: 'not_proven' }, 'not_proven']
  ]
  for (const [name, over, verdict] of notHolding) {
    test(`${name} may not be posted`, async () => {
      const s = setup({ checker: { raw: judgement(over) } })
      expect(await s.outcome()).toMatchObject({ kind: 'rejected', verdict })
    })
  }

  const unchecked: [string, Answer, string][] = [
    ['a missing program', new Error('spawn codex ENOENT'), 'agent_missing'],
    ['a refused sign-in', new Error('no Codex subscription login found at /x. Sign in'), 'sign_in_refused'],
    [
      'a sign-in the agent refuses',
      { hasResult: false, errors: ['Not logged in · Please run /login'] },
      'sign_in_refused'
    ],
    [
      'a usage limit',
      { hasResult: false, usageLimit: { agent: 'codex', message: 'usage limit', resetAtMs: null } },
      'usage_limit'
    ],
    ['an unusable judgement', { raw: { nope: 1 } }, 'unusable'],
    ['no judgement', { hasResult: false }, 'missing']
  ]
  for (const [name, checker, reason] of unchecked) {
    test(`${name} reads as not checked`, async () => {
      const s = setup({ checker })
      const outcome = await s.outcome()
      expect(outcome).toMatchObject({ kind: 'unchecked', reason })
      const result = await s.ask()
      if (result.kind === 'kept') expect(renderAdvice(result.record, false)).toContain('was not checked')
    })
  }

  test('the same failures of the first session are outcomes too', async () => {
    const s = setup({ advisor: new Error('spawn claude ENOENT') })
    expect(await s.outcome()).toMatchObject({ kind: 'no_answer', reason: 'agent_missing' })
  })
})

describe('what the Log is told of the sessions', () => {
  const spent = { durationMs: 1200, usage: { inputTokens: 30, outputTokens: 9, cacheReadInputTokens: 4 } }
  const figures = { durationMs: 1200, inputTokens: 30, outputTokens: 9, cacheReadInputTokens: 4 }
  const head_ = () => ({ round: 1, key: `person:7-1-${head}`, adviceId: `7-1-${head}` })

  for (const [chosen, first, second] of [
    ['claude', 'claude-code', 'codex'],
    ['codex', 'codex', 'claude-code']
  ] as const) {
    test(`the agent, model, time and tokens of both sessions, ${first} first`, async () => {
      const s = setup({ setting: { agent: chosen }, advisor: spent, checker: spent })
      await s.ask()
      expect(s.written).toEqual([
        { what: 'asked', ...head_() },
        { what: 'answered', ...head_(), agent: first, model: 'm-1', outcome: 'ruling', ...figures },
        { what: 'checked', ...head_(), agent: second, model: 'm-2', outcome: 'holds', ...figures }
      ])
    })
  }

  const answeredAs: [string, Answer, object][] = [
    ['a refused answer', { raw: advice({ citations: [] }) }, { outcome: 'refused', reason: 'uncited' }],
    ['no answer', { hasResult: false }, { outcome: 'no_answer', reason: 'missing' }],
    [
      'an answer a person must decide',
      { raw: advice({ ruling: null, personDecides: 'the Surface changes', changedFiles: [] }) },
      { outcome: 'person' }
    ]
  ]
  for (const [name, advisor, said] of answeredAs) {
    test(`${name} is recorded with its code alone, and tokens that were not reported are absent`, async () => {
      const s = setup({ advisor })
      await s.ask()
      expect(s.written).toEqual([
        { what: 'asked', ...head_() },
        { what: 'answered', ...head_(), agent: 'claude-code', model: 'm-1', ...said }
      ])
    })
  }

  const checkedAs: [string, Answer, object][] = [
    ['a check without a verdict', { raw: { nope: 1 } }, { outcome: 'unchecked', reason: 'unusable' }],
    ['a check that gave no answer', { hasResult: false }, { outcome: 'unchecked', reason: 'missing' }],
    ['a ruling that is wrong', { raw: judgement({ verdict: 'wrong' }) }, { outcome: 'wrong' }]
  ]
  for (const [name, checker, said] of checkedAs) {
    test(`${name} is recorded with its code alone`, async () => {
      const s = setup({ checker })
      await s.ask()
      expect(s.written[2]).toEqual({ what: 'checked', ...head_(), agent: 'codex', model: 'm-2', ...said })
    })
  }

  const told = (s: Setup) => s.written.map((w) => [w.what, w.outcome, w.reason])

  test('a first session that cannot be started is a question not asked', async () => {
    const s = setup({ request: { scratchParent: join(tmp(), 'not', 'there') } })
    expect((await s.outcome())?.kind).toBe('no_answer')
    expect(s.sessions).toEqual([])
    expect(told(s)).toEqual([['not_asked', undefined, 'facts_unreadable']])
  })

  test('a check that cannot be started has no record of a check', async () => {
    const s: Setup = setup({
      onSession: () => {
        s.request.scratchParent = join(tmp(), 'not', 'there')
      }
    })
    expect((await s.outcome())?.kind).toBe('unchecked')
    expect(s.sessions).toHaveLength(1)
    expect(told(s)).toEqual([
      ['asked', undefined, undefined],
      ['answered', 'ruling', undefined]
    ])
  })

  test('an error in reading an answer keeps the time and tokens of its session', async () => {
    const raw = Object.defineProperty({}, 'advice', {
      enumerable: true,
      get: () => {
        throw new Error('unreadable')
      }
    })
    const s = setup({ advisor: { raw, ...spent } })
    expect((await s.outcome())?.kind).toBe('no_answer')
    expect(s.written[1]).toEqual({
      what: 'answered',
      ...head_(),
      agent: 'claude-code',
      model: 'm-1',
      outcome: 'no_answer',
      reason: 'provider_error',
      ...figures
    })
  })

  test('a kept file that cannot be counted stops the command and records that nothing was asked', async () => {
    const s = setup()
    const folder = adviceFolder(s.request.runtimeDir)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'another.json'), 'not json')
    await expect(s.ask()).rejects.toThrow('is not valid')
    expect(s.sessions).toEqual([])
    expect(told(s)).toEqual([['not_asked', undefined, 'facts_unreadable']])
  })
})
