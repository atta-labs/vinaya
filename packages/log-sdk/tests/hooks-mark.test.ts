import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ATTRIBUTE_NAMES as A } from '../src/contract/catalogue.js'
import { traceIdFor } from '../src/contract/ids.js'
import { clearSessionMark, hookRunId, MARK_CHECK_MS } from '../src/hooks/core.js'
import { createFolderSource } from '../src/reader/folder-source.js'
import { fixture } from './bin-fixture.js'

const entry = fileURLToPath(new URL('../src/bin/vinaya-log.ts', import.meta.url))

/** A checkout whose hooks and `vinaya-log mark` run as a coding agent's session runs them, with no session id unless given. */
function checkout() {
  const log = fixture()
  const env = (extra: Record<string, string> = {}) => {
    const { CLAUDE_CODE_SESSION_ID: _id, CLAUDE_PROJECT_DIR: _dir, ...rest } = process.env
    return { ...rest, VINAYA_REPO: '', VINAYA_WORK_REF: '', VINAYA_LOG_FORGE_SYNC: 'off', ...extra }
  }
  const hook = async (host: 'codex' | 'claude-code', event: string, session: string) => {
    const child = Bun.spawn([process.execPath, entry, 'hook', host], {
      cwd: log.cwd,
      env: env(host === 'claude-code' ? { CLAUDE_PROJECT_DIR: log.cwd } : {}),
      stdin: Buffer.from(JSON.stringify({ hook_event_name: event, session_id: session, model: 'm' })),
      stdout: 'pipe',
      stderr: 'pipe'
    })
    const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' })
  }
  const mark = (args: string[], extra: Record<string, string> = {}) => {
    const result = Bun.spawnSync([process.execPath, entry, 'mark', ...args], { cwd: log.cwd, env: env(extra) })
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
  }
  const state = (runId: string) =>
    JSON.parse(readFileSync(join(log.folder, '.hook-state', `${runId}.json`), 'utf8')) as {
      mark?: { workRef: string; workflow: string }
    }
  return { ...log, hook, mark, state }
}

const work = ['--work', 'acme/widgets#12', '--workflow', 'vibe']

test('the mark command marks the one session run live in the checkout, with no session id variable', async () => {
  const c = checkout()
  try {
    await c.hook('codex', 'SessionStart', 'one')
    await c.hook('codex', 'UserPromptSubmit', 'one')
    const result = c.mark(work)
    const runId = hookRunId('codex', 'one')
    expect(result).toEqual({
      code: 0,
      stdout: `vinaya-log mark: ${runId} marked with acme/widgets#12, workflow vibe\n`,
      stderr: ''
    })
    expect(c.state(runId).mark).toEqual({ workRef: 'acme/widgets#12', workflow: 'vibe' })
  } finally {
    c.clean()
  }
}, 60_000)

test('both hosts keep the qualified Issue reference a mark gave in the session state across later prompts', async () => {
  for (const host of ['claude-code', 'codex'] as const) {
    const c = checkout()
    try {
      await c.hook(host, 'SessionStart', 'one')
      await c.hook(host, 'UserPromptSubmit', 'one')
      expect(c.mark(work).code).toBe(0)
      const runId = hookRunId(host, 'one')
      expect(c.state(runId).mark).toEqual({ workRef: 'acme/widgets#12', workflow: 'vibe' })
      await c.hook(host, 'UserPromptSubmit', 'one')
      expect(c.state(runId).mark).toEqual({ workRef: 'acme/widgets#12', workflow: 'vibe' })
    } finally {
      c.clean()
    }
  }
}, 60_000)

test('the mark command refuses, saying why, when no session run is live or two are', async () => {
  const c = checkout()
  try {
    const none = c.mark(work)
    expect(none.code).toBe(1)
    expect(none.stderr).toContain('no session run is live in this checkout')

    await c.hook('codex', 'UserPromptSubmit', 'one')
    await c.hook('codex', 'UserPromptSubmit', 'two')
    const two = c.mark(work)
    expect(two.code).toBe(1)
    expect(two.stderr).toContain('2 session runs are live in this checkout')
    expect(two.stderr).toContain('cannot tell which is current')
    expect(c.state(hookRunId('codex', 'one')).mark).toBeUndefined()
    expect(c.state(hookRunId('codex', 'two')).mark).toBeUndefined()

    // A Codex turn's end leaves its run no longer live: the other one is then the only run, and is marked.
    await c.hook('codex', 'Stop', 'one')
    expect(c.mark(work).code).toBe(0)
    expect(c.state(hookRunId('codex', 'two')).mark?.workflow).toBe('vibe')
    expect(c.state(hookRunId('codex', 'one')).mark).toBeUndefined()
  } finally {
    c.clean()
  }
}, 60_000)

test('the mark command prefers CLAUDE_CODE_SESSION_ID when it is set, whatever else is live', async () => {
  const c = checkout()
  try {
    await c.hook('codex', 'UserPromptSubmit', 'one')
    await c.hook('claude-code', 'SessionStart', 'claude')
    const result = c.mark(work, { CLAUDE_CODE_SESSION_ID: 'claude', CLAUDE_PROJECT_DIR: c.cwd })
    expect(result.code).toBe(0)
    expect(c.state(hookRunId('claude-code', 'claude')).mark).toEqual({ workRef: 'acme/widgets#12', workflow: 'vibe' })
    expect(c.state(hookRunId('codex', 'one')).mark).toBeUndefined()

    // A Claude Code session whose hooks never recorded it, or whose session ended, is not marked.
    const unknown = c.mark(work, { CLAUDE_CODE_SESSION_ID: 'unrecorded' })
    expect(unknown.code).toBe(1)
    expect(unknown.stderr).toContain('has no hook state here')
    await c.hook('claude-code', 'SessionEnd', 'claude')
    const ended = c.mark(work, { CLAUDE_CODE_SESSION_ID: 'claude' })
    expect(ended.code).toBe(1)
    expect(ended.stderr).toContain('is not open')
  } finally {
    c.clean()
  }
}, 60_000)

test('the mark command refuses a work reference or workflow it cannot carry, and asks for both', async () => {
  const c = checkout()
  try {
    await c.hook('codex', 'UserPromptSubmit', 'one')
    expect(c.mark(['--work', 'acme/widgets#12']).code).toBe(2)
    expect(c.mark(['--work', 'a\nb', '--workflow', 'vibe']).stderr).toContain('--work takes one line')
    expect(c.mark(['--work', 'x', '--workflow', 'no spaces']).stderr).toContain('--workflow takes a name')
    expect(c.state(hookRunId('codex', 'one')).mark).toBeUndefined()
  } finally {
    c.clean()
  }
}, 60_000)

test('a Codex session that has started and received no prompt is not live, so it makes no mark ambiguous', async () => {
  const c = checkout()
  try {
    await c.hook('codex', 'SessionStart', 'idle')
    const alone = c.mark(work)
    expect(alone.code).toBe(1)
    expect(alone.stderr).toContain('no session run is live in this checkout')
    await c.hook('codex', 'UserPromptSubmit', 'working')
    expect(c.mark(work).code).toBe(0)
    expect(c.state(hookRunId('codex', 'working')).mark?.workflow).toBe('vibe')
    expect(c.state(hookRunId('codex', 'idle')).mark).toBeUndefined()
  } finally {
    c.clean()
  }
}, 60_000)

test('a live record entry not shaped as a session run id is never counted or marked', async () => {
  const c = checkout()
  try {
    await c.hook('codex', 'UserPromptSubmit', 'one')
    const directory = join(c.folder, '.hook-state')
    // The checkout's record is named by the SHA-256 of its real path, as the hooks name it.
    const live = `live-${traceIdFor(realpathSync(c.cwd))}.json`
    const record = JSON.parse(readFileSync(join(directory, live), 'utf8'))
    record.runs['../../planted'] = { host: 'codex', seenAt: Date.now() }
    writeFileSync(join(directory, live), JSON.stringify(record))
    const result = c.mark(work)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain(hookRunId('codex', 'one'))
  } finally {
    c.clean()
  }
}, 60_000)

/** A session's hooks in a repository whose `gh` answers with one pull request of the marked Issue's task branch. */
function withForge(host: 'claude-code' | 'codex') {
  const log = fixture()
  const bin = join(log.cwd, 'fake-bin')
  mkdirSync(bin)
  const answer = join(log.cwd, 'pulls.json')
  const asked = join(log.cwd, 'gh-asked')
  // The answer is read before the ask is written down: a test that sees the ask may change the answer at once.
  const stub = `#!/bin/sh\nsaid=$(cat '${answer}')\necho "$@" >> '${asked}'\nprintf '%s' "$said"\n`
  writeFileSync(join(bin, 'gh'), stub, { mode: 0o755 })
  const { CLAUDE_CODE_SESSION_ID: _id, CLAUDE_PROJECT_DIR: _dir, ...rest } = process.env
  const env = {
    ...rest,
    PATH: [bin, process.env.PATH].join(delimiter),
    VINAYA_REPO: 'acme/widgets',
    VINAYA_WORK_REF: '',
    VINAYA_LOG_FORGE_SYNC: '',
    ...(host === 'claude-code' ? { CLAUDE_PROJECT_DIR: log.cwd } : {})
  }
  const runId = hookRunId(host, 'one')
  const folder = () => {
    const logs = join(log.folder, '..')
    return join(logs, readdirSync(logs)[0] ?? '')
  }
  const run = async (args: string[], stdin = '') => {
    const child = Bun.spawn([process.execPath, entry, ...args], {
      cwd: log.cwd,
      env,
      stdin: Buffer.from(stdin),
      stdout: 'pipe',
      stderr: 'pipe'
    })
    const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()])
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' })
  }
  return {
    ...log,
    runId,
    folder,
    hook: (event: string, more: object = {}) =>
      run(['hook', host], JSON.stringify({ hook_event_name: event, session_id: 'one', model: 'm', ...more })),
    mark: (ref: string) => run(['mark', '--work', ref, '--workflow', 'vibe']),
    forgeSays: (state: 'OPEN' | 'MERGED' | 'CLOSED') =>
      writeFileSync(
        answer,
        JSON.stringify([
          { number: 7, url: 'u', state, headRefOid: 'a', baseRefName: 'main', createdAt: '2026-01-01T00:00:00Z' }
        ])
      ),
    asks: () => (existsSync(asked) ? readFileSync(asked, 'utf8').trim().split('\n') : []),
    marked: () => JSON.parse(readFileSync(join(folder(), '.hook-state', `${runId}.json`), 'utf8')).mark,
    records: async () => (await createFolderSource({ runId, folder: folder() }).read()).records
  }
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000
  while (!condition() && Date.now() < deadline) await Bun.sleep(50)
  expect(condition()).toBe(true)
}

const call = (id: string) => ({ tool_name: 'Bash', tool_use_id: id, tool_input: { command: 'ls' } })

for (const host of ['claude-code', 'codex'] as const) {
  test(`${host}: a tool call finds the marked Issue's pull request merged elsewhere, and later records carry no work`, async () => {
    const c = withForge(host)
    try {
      await c.hook('SessionStart')
      await c.hook('UserPromptSubmit')
      await c.mark('acme/widgets#12')
      c.forgeSays('OPEN')
      await c.hook('PreToolUse', call('open'))
      await until(() => c.asks().length === 1)
      expect(c.asks()[0]).toContain('pr list --repo acme/widgets --head task/issue-12 --state all')

      // The forge is not asked again at once, however many tools are called.
      c.forgeSays('MERGED')
      const stamp = join(c.folder(), '.hook-state', `${c.runId}.mark-checked`)
      await c.hook('PostToolUse', call('open'))
      await Bun.sleep(1500)
      expect(c.asks().length).toBe(1)
      expect(c.marked()).toEqual({ workRef: 'acme/widgets#12', workflow: 'vibe' })

      const past = new Date(Date.now() - MARK_CHECK_MS - 1000)
      utimesSync(stamp, past, past)
      await c.hook('PreToolUse', call('merged'))
      await until(() => c.marked() === undefined)

      await c.hook('PreToolUse', call('after'))
      await c.hook('PostToolUse', call('after'))
      const steps = (await c.records()).filter((r) => r.attributes[A.toolCallId] !== undefined)
      const workOf = (id: string) =>
        steps
          .filter((r) => r.attributes[A.toolCallId] === id)
          .map((r) => [r.attributes[A.workRef], r.attributes[A.workflowName]])
      expect(workOf('open')).toEqual([
        ['acme/widgets#12', 'vibe'],
        ['acme/widgets#12', 'vibe']
      ])
      expect(workOf('after')).toEqual([
        [undefined, undefined],
        [undefined, undefined]
      ])
      // Work shipped next marks the session again.
      await c.mark('acme/widgets#13')
      expect(c.marked()).toEqual({ workRef: 'acme/widgets#13', workflow: 'vibe' })
    } finally {
      c.clean()
    }
  }, 60_000)

  test(`${host}: a turn that ends with no recorded branch still ends the mark of an Issue whose pull request closed`, async () => {
    const c = withForge(host)
    try {
      await c.hook('SessionStart')
      await c.hook('UserPromptSubmit')
      await c.mark('acme/widgets#12')
      c.forgeSays('CLOSED')
      await c.hook('Stop')
      await until(() => c.marked() === undefined)
    } finally {
      c.clean()
    }
  }, 60_000)
}

test('only the mark whose work ended is taken off: a session marked with other work meanwhile keeps it', async () => {
  const c = checkout()
  try {
    await c.hook('codex', 'UserPromptSubmit', 'one')
    expect(c.mark(work).code).toBe(0)
    const runId = hookRunId('codex', 'one')
    expect(await clearSessionMark(c.folder, runId, { workRef: 'acme/widgets#11', workflow: 'vibe' })).toBe(false)
    expect(c.state(runId).mark).toEqual({ workRef: 'acme/widgets#12', workflow: 'vibe' })
    expect(await clearSessionMark(c.folder, runId, { workRef: 'acme/widgets#12', workflow: 'vibe' })).toBe(true)
    expect(c.state(runId).mark).toBeUndefined()
  } finally {
    c.clean()
  }
}, 60_000)
