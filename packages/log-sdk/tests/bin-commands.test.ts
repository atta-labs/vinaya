import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { commands } from '../src/bin/commands.js'
import { connect } from '../src/writer/connect.js'
import { fixture } from './bin-fixture.js'

test('every SDK subject function has exactly one command', async () => {
  const handle = connect({ runId: 'coverage', destination: false })
  const methods = Object.entries(handle).flatMap(([group, value]) =>
    group === 'settings' || value === null || typeof value !== 'object'
      ? []
      : Object.entries(value)
          .filter(([, fn]) => typeof fn === 'function')
          .map(([method]) => group + '.' + method)
  )
  expect([...commands.values()].map(({ group, method }) => group + '.' + method).sort()).toEqual(methods.sort())
  await handle.shutdown()
})

test('each command invocation writes its own file and sequence', async () => {
  const repo = fixture()
  try {
    expect(repo.call(['change', 'merged', '--run', 'test-run', '--json', '{}']).exitCode).toBe(0)
    expect(repo.call(['run', 'alive', '--run', 'test-run'], '{}').exitCode).toBe(0)
    const { records } = await repo.read()
    expect(records.map((record) => record.name).sort()).toEqual(['vinaya.change.merged', 'vinaya.run.alive'])
    expect(records.map((record) => record.seq)).toEqual([1, 1])
    expect(new Set(records.map((record) => record.writerId)).size).toBe(2)
    expect(records.every((record) => record.provenance === 'reported')).toBe(true)
    expect(readdirSync(repo.folder)).toHaveLength(2)
  } finally {
    repo.clean()
  }
})

test('usage recorded writes the cost-unknown reason beside the tokens', async () => {
  const repo = fixture()
  try {
    expect(repo.call(['agent', 'sent', '--run', 'test-run', '--json', '{"seat":"developer"}']).exitCode).toBe(0)
    const fields = '{"inputTokens":7,"costUnknownReason":"not_priced"}'
    expect(repo.call(['usage', 'recorded', '--run', 'test-run', '--json', fields]).exitCode).toBe(0)
    const { records } = await repo.read()
    const usage = records.find((record) => record.name === 'vinaya.usage.recorded')
    expect(usage?.attributes['vinaya.usage.cost_unknown_reason']).toBe('not_priced')
    expect(usage?.attributes['gen_ai.usage.input_tokens']).toBe(7)
  } finally {
    repo.clean()
  }
})

test('a time field given as a date string is recorded at that time', async () => {
  const repo = fixture()
  try {
    const fields = '{"when":"2026-12-06T06:31:26Z","reason":"reverted by a later change"}'
    expect(repo.call(['change', 'reverted', '--run', 'test-run', '--json', fields]).exitCode).toBe(0)
    const { records } = await repo.read()
    const reverted = records.find((record) => record.name === 'vinaya.change.reverted')
    expect(reverted?.time).toBe(String(Date.parse('2026-12-06T06:31:26Z') * 1_000_000))
  } finally {
    repo.clean()
  }
})

test('a time field that is not a date is refused', () => {
  const repo = fixture()
  try {
    expect(repo.call(['change', 'reverted', '--run', 'test-run', '--json', '{"when":"yesterday-ish"}']).exitCode).toBe(
      1
    )
  } finally {
    repo.clean()
  }
})

/** How long a detached run is waited for, and how long none is watched for. */
const STARTED_MS = 20_000
const NONE_MS = 2500

/**
 * A repository with followed pull requests, a stand-in `gh` that logs its calls, and a trace of every `vinaya-log`
 * process started in it, detached ones included.
 */
function following(entries: Record<number, { ended?: 'merged' | 'closed'; askedAt?: number }>) {
  const repo = fixture()
  // Bound here, not at the top level: a top-level repository path beside this file's folder reads would make the
  // test selector take it for a folder-scanning test.
  const entry = fileURLToPath(new URL('../src/bin/vinaya-log.ts', import.meta.url))
  const bin = join(repo.cwd, '..', 'bin')
  const calls = join(repo.cwd, '..', 'gh-calls')
  const starts = join(repo.cwd, '..', 'starts')
  const down = join(repo.cwd, '..', 'down')
  const folder = join(repo.cwd, '..', 'runtime', 'logs', 'acme-widgets')
  const followed = join(folder, '.forge-sync', 'followed')
  mkdirSync(bin)
  mkdirSync(followed, { recursive: true })
  const pull = {
    number: 7,
    url: 'https://github.com/acme/widgets/pull/7',
    state: 'OPEN',
    headRefName: 'task/issue-34',
    headRefOid: 'a'.repeat(40),
    baseRefName: 'main',
    createdAt: new Date().toISOString()
  }
  writeFileSync(
    join(bin, 'gh'),
    [
      '#!/bin/sh',
      `echo "$@" >> '${calls}'`,
      `[ -e '${down}' ] && exit 1`,
      'case "$*" in',
      `  "pr view"*) echo '${JSON.stringify(pull)}' ;;`,
      `  *check-runs*) echo '{"check_runs":[]}' ;;`,
      `  *status*) echo '{"statuses":[]}' ;;`,
      "  *) echo '[]' ;;",
      'esac'
    ].join('\n')
  )
  chmodSync(join(bin, 'gh'), 0o755)
  writeFileSync(join(repo.cwd, 'bunfig.toml'), 'preload = ["./trace.ts"]\n')
  writeFileSync(
    join(repo.cwd, 'trace.ts'),
    `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(starts)}, process.argv.slice(2).join(' ') + '\\n')\n`
  )
  for (const [number, { ended, askedAt }] of Object.entries(entries)) {
    writeFileSync(
      join(followed, `${number}.json`),
      JSON.stringify({
        runId: 'review-run',
        workRef: 'acme/widgets#34',
        workflow: 'vibe',
        ...(askedAt === undefined ? {} : { askedAt }),
        state: { pr: Number(number), ...(ended === undefined ? {} : { ended }) }
      })
    )
  }
  const lines = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [])
  const run = (args: string[], stdin?: object, extra: Record<string, string> = {}) => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      VINAYA_REPO: 'acme/widgets',
      CLAUDE_PROJECT_DIR: repo.cwd,
      PATH: [bin, process.env.PATH].join(delimiter),
      ...extra
    }
    if (extra.VINAYA_LOG_FORGE_SYNC === undefined) delete env.VINAYA_LOG_FORGE_SYNC
    const result = Bun.spawnSync([process.execPath, entry, ...args], {
      cwd: repo.cwd,
      env,
      ...(stdin === undefined ? {} : { stdin: Buffer.from(JSON.stringify(stdin)) })
    })
    expect(result.exitCode).toBe(0)
  }
  const syncs = () => lines(starts).filter((line) => line.startsWith('forge sync'))
  const until = async (done: () => boolean) => {
    const deadline = Date.now() + STARTED_MS
    while (!done() && Date.now() < deadline) await Bun.sleep(50)
    expect(done()).toBe(true)
  }
  return {
    run,
    syncs,
    until,
    views: () => lines(calls).filter((line) => line.startsWith('pr view')),
    calls: () => lines(calls),
    /** Waits long enough for a detached run to have started, had one been. */
    settle: () => Bun.sleep(NONE_MS),
    askedAt: (number: number): number | undefined =>
      JSON.parse(readFileSync(join(followed, `${number}.json`), 'utf8')).askedAt,
    breakForge: () => writeFileSync(down, ''),
    clean: repo.clean
  }
}

const stop = (session: string, extra: object = {}) => ({ hook_event_name: 'Stop', session_id: session, ...extra })

for (const host of ['claude-code', 'codex']) {
  test(`the end of a turn on ${host} with no recorded branch asks about a followed pull request in one run`, async () => {
    const f = following({ 7: {}, 8: { ended: 'merged' } })
    try {
      f.run(['hook', host], stop('session-1'))
      await f.until(() => f.calls().some((line) => line.includes('/status')))
      await f.settle()
      expect(f.syncs()).toHaveLength(1)
      expect(f.views()).toHaveLength(1)
      expect(f.views()[0]).toStartWith('pr view 7 ')
    } finally {
      f.clean()
    }
  }, 60_000)
}

test('a turn-end asks about a followed pull request again only after ten minutes, also when the forge failed', async () => {
  const f = following({ 7: {} })
  try {
    f.breakForge()
    f.run(['hook', 'claude-code'], stop('session-1'))
    await f.until(() => f.views().length === 1)
    expect(f.askedAt(7)).toBeGreaterThan(Date.now() - 60_000)
    f.run(['hook', 'claude-code'], stop('session-1'))
    f.run(['hook', 'codex'], stop('session-2'))
    await f.settle()
    expect(f.syncs()).toHaveLength(1)
    expect(f.views()).toHaveLength(1)
  } finally {
    f.clean()
  }
}, 60_000)

test('a turn-end never asks about a followed pull request once every one has ended', async () => {
  const f = following({ 7: { ended: 'merged' }, 8: { ended: 'closed' } })
  try {
    f.run(['hook', 'claude-code'], stop('session-1'))
    f.run(['hook', 'codex'], stop('session-2'))
    await f.settle()
    expect(f.syncs()).toEqual([])
    expect(f.calls()).toEqual([])
  } finally {
    f.clean()
  }
}, 60_000)

test("a subagent's turn-end never asks about a followed pull request", async () => {
  const f = following({ 7: {} })
  try {
    const agent = { agent_id: 'agent-1', agent_type: 'worker' }
    f.run(['hook', 'claude-code'], stop('session-1', agent))
    f.run(['hook', 'claude-code'], { ...stop('session-1', agent), hook_event_name: 'SubagentStop' })
    f.run(['hook', 'codex'], stop('session-2', agent))
    f.run(['hook', 'codex'], { ...stop('session-2', agent), hook_event_name: 'SubagentStop' })
    await f.settle()
    expect(f.syncs()).toEqual([])
    expect(f.calls()).toEqual([])
  } finally {
    f.clean()
  }
}, 60_000)

test('with the turn-end sync off, a turn-end never asks about a followed pull request', async () => {
  const f = following({ 7: {} })
  try {
    f.run(['hook', 'claude-code'], stop('session-1'), { VINAYA_LOG_FORGE_SYNC: 'off' })
    f.run(['hook', 'codex'], stop('session-2'), { VINAYA_LOG_FORGE_SYNC: 'off' })
    await f.settle()
    expect(f.syncs()).toEqual([])
    expect(f.calls()).toEqual([])
  } finally {
    f.clean()
  }
}, 60_000)

test('a full sync asks about a followed pull request that is open, however lately it was asked', () => {
  const f = following({ 7: { askedAt: Date.now() }, 8: { ended: 'closed' } })
  try {
    f.run(['forge', 'sync'])
    expect(f.views()).toHaveLength(1)
    expect(f.views()[0]).toStartWith('pr view 7 ')
  } finally {
    f.clean()
  }
}, 60_000)
