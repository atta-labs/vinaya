import { expect, test } from 'bun:test'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { traceIdFor } from '../src/contract/ids.js'
import { hookRunId } from '../src/hooks/core.js'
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
