/**
 * The Developer's turn of a vibe Issue, end to end: session records written in Claude Code's and Codex's own shapes,
 * read by `vibe-session`, written to a real Log folder by `recordVibeWork`, read back with the SDK's reader and drawn
 * by Mission Control's own reading beside a review's run.
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFolderSource, createReader, identityOf, type OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { connect } from '@attalabs/vinaya-log-sdk/writer'
import { createRunRecorder } from '@harness/kernel/log/run-recorder.js'
import { emptyPicture, type TaskPicture } from '@harness/workflow/tools/mission-control/picture.js'
import { reduceAllRecords } from '@harness/workflow/tools/mission-control/reading.js'
import { recordVibeWork, type VibeWorkDeps, type VibeWorkInput } from './vibe-record'
import { readSessionWork } from './vibe-session'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-vibe-record-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const REPOSITORY = 'acme/widgets'
const BRANCH = 'vibe/feature'
const HOME = join(root, 'home')
const repo = join(root, 'repo')
const env = { HOME }

/** An hour ago: the sessions' records, the branch and its commits all lie in the past, as they do when work is shipped. */
const START = Date.now() - 60 * 60_000

const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, GIT_COMMITTER_DATE: new Date(START - 60_000).toISOString() }
  }).trim()
const lines = (entries: object[]) => `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`

function commit(file: string, content: string): string {
  writeFileSync(join(repo, file), content)
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', file)
  return git('rev-parse', 'HEAD')
}

mkdirSync(repo, { recursive: true })
git('init', '-q', '-b', 'main')
const base = commit('a.txt', 'one\n')
git('checkout', '-qb', BRANCH)
const head = commit('b.txt', 'two\nthree\n')

const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString()

const usage = (input: number, cacheRead: number, cacheCreation: number, output: number) => ({
  input_tokens: input,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: cacheCreation,
  output_tokens: output
})

/** One Claude Code record line of the branch. */
function claude(type: 'user' | 'assistant', minutes: number, over: Record<string, unknown> = {}) {
  return { type, timestamp: at(minutes), sessionId: 'mine', gitBranch: BRANCH, cwd: repo, ...over }
}

const project = join(HOME, '.claude', 'projects', 'p')
mkdirSync(join(project, 'mine', 'subagents'), { recursive: true })
writeFileSync(
  join(project, 'mine.jsonl'),
  lines([
    claude('user', 0),
    // One message written twice as it streams: the last usage stands.
    claude('assistant', 1, { message: { id: 'm1', model: 'claude-opus', usage: usage(1, 10, 100, 1) } }),
    claude('assistant', 1, { message: { id: 'm1', model: 'claude-opus', usage: usage(1, 10, 100, 5) } }),
    claude('assistant', 2, { gitBranch: 'other', message: { id: 'm2', model: 'claude-x', usage: usage(9, 9, 9, 9) } }),
    claude('assistant', 3, { cwd: '/elsewhere', message: { id: 'm3', model: 'claude-y', usage: usage(9, 9, 9, 9) } }),
    claude('assistant', 4, { message: { id: 'm4', model: 'claude-opus', usage: usage(2, 20, 0, 7) } })
  ])
)
writeFileSync(
  join(project, 'mine', 'subagents', 'agent-1.jsonl'),
  lines([
    claude('assistant', 5, {
      isSidechain: true,
      message: { id: 's1', model: 'claude-haiku', usage: usage(3, 0, 0, 2) }
    })
  ])
)
// The Planner Vinaya dispatched while shipping: it started inside the dispatched span.
writeFileSync(
  join(project, 'planner.jsonl'),
  lines([
    claude('assistant', 31, {
      sessionId: 'planner',
      message: { id: 'p1', model: 'claude-planner', usage: usage(500, 0, 0, 500) }
    })
  ])
)

const codexDay = join(HOME, '.codex', 'sessions', '2026', '01', '01')
mkdirSync(codexDay, { recursive: true })
writeFileSync(
  join(codexDay, 'rollout-a.jsonl'),
  lines([
    { type: 'session_meta', timestamp: at(10), payload: { cwd: repo, git: { branch: BRANCH } } },
    { type: 'turn_context', timestamp: at(11), payload: { turn_id: 't1', cwd: repo, model: 'gpt-test' } },
    {
      type: 'token_usage_record',
      timestamp: at(12),
      payload: {
        turn_id: 't1',
        response_id: 'r1',
        model: 'gpt-test',
        // As Codex writes it: the input count already holds the cached tokens.
        usage: { input_tokens: 40, cached_input_tokens: 30, output_tokens: 4, total_tokens: 44 }
      }
    }
  ])
)

const WINDOW = { branch: BRANCH, roots: [repo], untilMs: START + 60 * 60_000 }
const DISPATCHED = [{ fromMs: START + 30 * 60_000, toMs: START + 32 * 60_000 }]

describe('reading what the sessions recorded', () => {
  it('names a Codex model from the turn record when no usage line was written', () => {
    const home = join(root, 'codex-only')
    const day = join(home, '.codex', 'sessions', '2026', '01', '01')
    mkdirSync(day, { recursive: true })
    writeFileSync(
      join(day, 'rollout-b.jsonl'),
      lines([
        { type: 'session_meta', timestamp: at(10), payload: { cwd: repo, git: { branch: BRANCH } } },
        { type: 'turn_context', timestamp: at(11), payload: { turn_id: 't1', model: 'gpt-turn' } }
      ])
    )
    const [work] = readSessionWork({ HOME: home }, WINDOW)
    expect(work).toMatchObject({ agent: 'codex', models: ['gpt-turn'], model: 'gpt-turn' })
    expect(work?.inputTokens).toBeUndefined()
  })

  it('takes each agent’s models, tokens and times from records of this branch and this repository only', () => {
    expect(readSessionWork(env, { ...WINDOW, dispatched: DISPATCHED })).toEqual([
      {
        agent: 'claude-code',
        startMs: START,
        endMs: START + 5 * 60_000,
        models: ['claude-opus'],
        model: 'claude-opus',
        inputTokens: 111 + 22 + 3,
        outputTokens: 5 + 7 + 2,
        cacheReadInputTokens: 30
      },
      {
        agent: 'codex',
        startMs: START + 10 * 60_000,
        endMs: START + 12 * 60_000,
        models: ['gpt-test'],
        model: 'gpt-test',
        inputTokens: 40,
        outputTokens: 4,
        cacheReadInputTokens: 30
      }
    ])
  })

  it('gives no token total when one of an agent’s sessions reports no usage', () => {
    const home = join(root, 'codex-partial')
    const day = join(home, '.codex', 'sessions', '2026', '01', '01')
    mkdirSync(day, { recursive: true })
    const thread = (name: string, ...entries: object[]) =>
      writeFileSync(
        join(day, `rollout-${name}.jsonl`),
        lines([
          { type: 'session_meta', timestamp: at(10), payload: { cwd: repo, git: { branch: BRANCH } } },
          { type: 'turn_context', timestamp: at(11), payload: { turn_id: name, model: 'gpt-test' } },
          ...entries
        ])
      )
    thread('counted', {
      type: 'token_usage_record',
      timestamp: at(12),
      payload: { response_id: 'r9', model: 'gpt-test', usage: { input_tokens: 4, output_tokens: 1 } }
    })
    thread('uncounted')
    const [work] = readSessionWork({ HOME: home }, WINDOW)
    expect(work?.models).toEqual(['gpt-test'])
    expect(work?.inputTokens).toBeUndefined()
  })

  it('leaves out what was written before the window, and answers nothing for a branch no record names', () => {
    expect(readSessionWork(env, { ...WINDOW, sinceMs: START + 11 * 60_000 }).map((w) => w.agent)).toContain('codex')
    expect(readSessionWork(env, { ...WINDOW, branch: 'vibe/none' })).toEqual([])
  })
})

const LOG = join(root, 'logs')
const FOLDER = join(LOG, 'acme-widgets')
const runtime = join(root, 'runtime')
const errors: unknown[] = []

const deps = (now: number): VibeWorkDeps => ({
  runtimeDir: () => runtime,
  now: () => now,
  readWork: readSessionWork,
  readIssue: async () => ({
    title: 'Say more about vibe work',
    tracker: 'github',
    url: 'https://github.com/acme/widgets/issues/7',
    projects: ['widgets'],
    sources: ['specs/planned.md']
  }),
  recorder: () =>
    createRunRecorder({
      runId: () => 'unused',
      workRef: () => undefined,
      repository: () => REPOSITORY,
      place: (repository) => ({ folder: LOG, repository }),
      processIdentity: () => undefined,
      runIdentity: () => ({ flowId: 'vibe' }),
      sender: () => ({ request: () => {}, remember: () => {}, drain: async () => {} }),
      environment: () => ({}),
      home: () => root,
      cwd: () => repo,
      onError: (error) => errors.push(error)
    })
})

const input: VibeWorkInput = {
  env,
  cwd: repo,
  issue: 7,
  repository: REPOSITORY,
  pullRequest: 9,
  branch: BRANCH,
  head,
  base,
  checks: { startMs: START + 20 * 60_000, endMs: START + 21 * 60_000 },
  dispatched: DISPATCHED,
  sources: ['specs/read.md']
}

function handle(runId: string, processName?: string) {
  return connect({
    ...(processName === undefined ? {} : { processName }),
    runId,
    repository: REPOSITORY,
    repoRoot: repo,
    runtimeDir: runtime,
    destination: { folder: LOG },
    workRef: `${REPOSITORY}#7`,
    workflow: 'vibe',
    identity: { flowId: 'vibe' },
    onError: (error) => errors.push(error)
  })
}

/** A review as `vinaya vibe review` records one: its own run, its turns and verdicts numbered round one. */
async function review(runId: string, verdict: 'approve' | 'changes_requested', startTime: number) {
  const log = handle(runId)
  log.run.started({ process: 'vibe', seats: [{ seat: 'code-reviewer' }, { seat: 'security' }], startTime })
  for (const seat of ['code-reviewer', 'security']) {
    const agent = log.agent.sent({ seat, model: 'claude-review', round: 1, startTime })
    log.agent.returned({ agent, endTime: startTime + 1000 })
  }
  log.review.verdicts({
    seats: [
      { seat: 'code-reviewer', verdict },
      { seat: 'security', verdict: 'approve' }
    ],
    blockingCount: verdict === 'approve' ? 0 : 1,
    findings: []
  })
  log.run.ended(verdict === 'approve' ? { outcome: 'ready' } : { outcome: 'stopped', errorType: 'review_refused' })
  await log.flush()
}

const received: OtelRecord[] = []
const seen = new Set<string>()

/** The board's picture of everything written so far, the records taken in the order they were written. */
async function picture(): Promise<TaskPicture> {
  const runs = new Set(readdirSync(FOLDER).map((file) => file.split('~')[0] as string))
  const added: OtelRecord[] = []
  for (const runId of runs) {
    const { records } = await createReader(createFolderSource({ folder: FOLDER, runId })).readAll()
    added.push(...records.filter((record) => !seen.has(identityOf(record))))
  }
  for (const record of added) seen.add(identityOf(record))
  received.push(...added)
  const events = received.map((record, i) => ({
    record,
    position: i + 1,
    receivedAt: Date.now()
  }))
  const tasks = reduceAllRecords(emptyPicture(), events).tasks
  expect(tasks).toHaveLength(1)
  return tasks[0] as TaskPicture
}

describe('a shipped vibe branch on the Log', () => {
  it('reads like a loop task: the developer’s seat, model, tokens, times, checks and rounds', async () => {
    const said = await recordVibeWork(input, deps(START + 40 * 60_000))
    expect(said).toContain('Recorded round 1')
    expect(said).toContain(`claude-code (claude-opus, 136 input and 14 output tokens, ${at(0)} to ${at(5)})`)
    expect(said).toContain('Recorded the checks as passed. Sources: specs/planned.md, specs/read.md.')
    expect(await recordVibeWork(input, deps(START + 41 * 60_000))).toContain('already recorded')
    await picture()
    await review('review-1', 'changes_requested', START + 42 * 60_000)

    let task = await picture()
    expect(errors).toEqual([])
    expect(task.title).toBe('Say more about vibe work')
    expect(task.model).toBe('gpt-test')
    expect(task.sources).toEqual(['specs/planned.md', 'specs/read.md'])
    expect(task.startedAt).toBe(START)
    expect(task.tokens.developer).toEqual({ input: 176, output: 18, unknownTurns: 0 })
    expect(task.rounds).toHaveLength(1)
    const [round] = task.rounds
    expect(round?.startedAt).toBe(START)
    expect(round?.checksGreen).toBe(true)
    expect(round?.seats.map((s) => [s.seat, s.state])).toEqual([
      ['developer', 'done'],
      ['code-reviewer', 'changes_requested'],
      ['security', 'done']
    ])
    expect(task.state).toBe('stopped_itself')
    // The verdicts name no round: they still decide the result of the round they landed on.
    expect(task.rounds[0]?.outcome).toBe('changes_requested')

    // The fixes, shipped again, are a second round; a later review's "round one" lands on it.
    writeFileSync(
      join(project, 'fix.jsonl'),
      lines([
        claude('assistant', 45, {
          sessionId: 'fix',
          message: { id: 'f1', model: 'claude-opus', usage: usage(4, 0, 0, 1) }
        })
      ])
    )
    const fixed = commit('c.txt', 'fix\n')
    const again = await recordVibeWork({ ...input, head: fixed, dispatched: undefined }, deps(START + 50 * 60_000))
    expect(again).toContain('Recorded round 2')
    await picture()
    await review('review-2', 'approve', START + 52 * 60_000)

    // The session that shipped ends later: its whole-session figures are not added to the developer's.
    const session = handle('session-1', 'claude-code')
    const main = handle('session-1', 'claude-code')
    session.run.started({ process: 'claude-code', startTime: START })
    const agent = main.agent.sent({ seat: 'main', model: 'claude-session', startTime: START + 55 * 60_000 })
    main.usage.recorded({ agent, inputTokens: 9999, outputTokens: 9999 })
    main.agent.returned({ agent, endTime: START + 56 * 60_000 })
    await main.flush()
    await session.flush()

    task = await picture()
    expect(task.rounds.map((r) => r.n)).toEqual([1, 2])
    expect(task.rounds[1]?.seats.map((s) => s.seat)).toEqual(['developer', 'code-reviewer', 'security'])
    expect(task.rounds[1]?.outcome).toBe('green')
    expect(task.tokens.developer).toEqual({ input: 180, output: 19, unknownTurns: 0 })
    expect(task.tokens.main).toBeUndefined()
    expect(task.models.main).toBeUndefined()

    // A later review of the same round that refuses takes the approval back.
    await review('review-3', 'changes_requested', START + 58 * 60_000)
    expect((await picture()).rounds[1]?.outcome).toBe('changes_requested')
  })

  it('keeps a review on its own round when the next round’s work began before the review ended', async () => {
    const nanos = (minutes: number) => String(BigInt(START + minutes * 60_000) * 1_000_000n)
    const reviewed = received.filter((record) => record.name === 'vinaya.review.verdicts')
    expect(reviewed).toHaveLength(3)
    // As a later reader meets them: by recorded time, the first review's verdicts at minute 46, after round two's work
    // began at minute 45 and before it was shipped at minute 50.
    const events = received
      .map((record) => (record === reviewed[0] ? { ...record, time: nanos(46) } : record))
      .sort((a, b) => Number(BigInt(a.time ?? 0) - BigInt(b.time ?? 0)))
      .map((record, i) => ({ record, position: i + 1, receivedAt: Date.now() }))
    const [task] = reduceAllRecords(emptyPicture(), events).tasks
    expect(task?.rounds[0]?.reviewers.map((v) => v.role)).toEqual(['code-reviewer', 'security'])
  })

  it('says a Log that takes nothing took nothing, and records the commit on the next ship', async () => {
    const failing = deps(START + 40 * 60_000)
    const silent: VibeWorkDeps = { ...failing, recorder: () => ({ ...failing.recorder(), failed: () => true }) }
    expect(await recordVibeWork({ ...input, issue: 11 }, silent)).toContain('did not take the work')
    expect(await recordVibeWork({ ...input, issue: 11 }, failing)).toContain('Recorded round 1')
  })

  it('records no model, tokens or developer turn when no session record names the branch', async () => {
    rmSync(FOLDER, { recursive: true, force: true })
    received.length = 0
    seen.clear()
    const said = await recordVibeWork({ ...input, issue: 8, branch: 'vibe/unseen' }, deps(START + 40 * 60_000))
    expect(said).toContain('No session record of this branch was found')
    const task = await picture()
    expect(task.model).toBeNull()
    expect(task.tokens).toEqual({})
  })
})
