import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadRoleContract } from '@harness/kernel/adapters/agents/manifest'
import { agentEnvAllowlist } from '@harness/kernel/adapters/agents/launch-env'
import {
  readOnlyEnvAllowlist,
  readOnlySessionFlow,
  startReadOnlySession,
  type ReadOnlySessionAgent,
  type ReadOnlySessionRequest
} from './session'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const ROLE = 'investigator'

/** A read-only capability contract of this test's own, so the test depends on no caller's seat folder. */
function fixtureContract(base: string) {
  const path = join(base, 'grants.yaml')
  writeFileSync(
    path,
    [
      `role: ${ROLE}`,
      'models: { claude: process-supplied, codex: process-supplied }',
      'capabilities:',
      '  read_files: allow',
      '  run_commands: deny',
      '  write_files: deny',
      '  network: []',
      '  web_fetch: deny',
      '  web_search: deny',
      '  subagents: deny',
      '  plan_tool: allow',
      '  view_image: allow',
      'mcp_tools: {}',
      'hooks: { background_shell: true, force_push: true, no_verify: true, default_branch_commit: true, write_scope: true }',
      'sandbox: enabled',
      ''
    ].join('\n')
  )
  return loadRoleContract(path)
}

function request(agent: ReadOnlySessionAgent): ReadOnlySessionRequest {
  const base = mkdtempSync(join(tmpdir(), 'read-only-session-test-'))
  folders.push(base)
  const stagedDir = join(base, 'code')
  mkdirSync(stagedDir)
  return {
    role: ROLE,
    // A contract held as a value: this role has no folder of its own.
    contract: fixtureContract(base),
    flowId: 'test-read-only-flow',
    question: 'Investigate.',
    prompt: 'Look and answer.',
    stagedDir,
    scratch: join(base, 'run'),
    outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    agent,
    timeoutMs: 20_000
  }
}

interface Spawned {
  command: string
  args: readonly string[]
  cwd: string | undefined
}

/** A fake spawn: the agent prints `lines` on stdout and exits cleanly. */
function fakeSpawn(lines: string[], exitCode = 0) {
  const spawned: Spawned[] = []
  const spawnFn = ((command: string, args: readonly string[], options?: { cwd?: string }) => {
    spawned.push({ command, args, cwd: options?.cwd })
    const stdout: Array<(chunk: string) => void> = []
    const close: Array<(code: number | null) => void> = []
    let started = false
    const start = () => {
      if (started) return
      started = true
      setTimeout(() => {
        for (const line of lines) for (const listener of stdout) listener(`${line}\n`)
        for (const listener of close) listener(exitCode)
      }, 0)
    }
    return {
      stdin: { write: () => {}, end: start },
      stdout: { on: (_event: string, listener: (chunk: string) => void) => void stdout.push(listener) },
      stderr: { on: () => {} },
      on: (event: string, listener: (code: number | null) => void) => {
        if (event === 'close') close.push(listener)
        start()
      },
      kill: () => {
        for (const listener of close) listener(null)
      }
    }
  }) as never
  return { spawned, spawnFn }
}

describe('a read-only session', () => {
  test('runs one Claude Code step under the caller role and returns its structured value', async () => {
    const { spawned, spawnFn } = fakeSpawn([
      JSON.stringify({ type: 'system', session_id: 'claude-session' }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        session_id: 'claude-session',
        structured_output: { ok: true }
      })
    ])
    const input = request('claude-code')
    const facts = await startReadOnlySession(input, spawnFn)
    expect(spawned).toHaveLength(1)
    expect(realpathSync(spawned[0]?.cwd ?? '')).toBe(realpathSync(input.stagedDir))
    expect(facts).toMatchObject({
      cancelled: false,
      timedOut: false,
      resumed: false,
      hasResult: true,
      raw: { ok: true },
      sessionId: 'claude-session'
    })
    expect(facts.terminal).toBe('success')
    expect(readFileSync(join(input.scratch, 'process', 'session.flow.yaml'), 'utf8')).toContain(`role: ${ROLE}`)
  })

  test('runs one Codex step under the caller role and returns its structured value', async () => {
    const { spawned, spawnFn } = fakeSpawn([
      JSON.stringify({ type: 'thread.started', thread_id: 'codex-thread' }),
      JSON.stringify({ type: 'turn.started' }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"ok":true}' } }),
      JSON.stringify({ type: 'turn.completed' })
    ])
    const input = request('codex')
    // The role launcher copies the caller's Codex login: point it at a fixture, never the real one.
    const login = mkdtempSync(join(tmpdir(), 'read-only-session-login-'))
    folders.push(login)
    writeFileSync(join(login, 'auth.json'), '{}')
    const previous = process.env.CODEX_HOME
    process.env.CODEX_HOME = login
    let facts: Awaited<ReturnType<typeof startReadOnlySession>>
    try {
      facts = await startReadOnlySession(input, spawnFn)
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previous
    }
    expect(spawned).toHaveLength(1)
    expect(facts).toMatchObject({ hasResult: true, raw: { ok: true }, sessionId: 'codex-thread', cancelled: false })
    expect(facts.terminal).toBe('turn.completed')
    expect(existsSync(join(input.scratch, 'generated'))).toBe(true)
  })

  test('a Claude session that ends at the usage limit reports the agent and the reset', async () => {
    const { spawnFn } = fakeSpawn(
      [
        JSON.stringify({
          type: 'rate_limit_event',
          rate_limit_info: { status: 'rejected', isUsingOverage: false, resetsAt: 1_900_000_000 }
        }),
        JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'limit', session_id: 's' })
      ],
      1
    )
    const facts = await startReadOnlySession(request('claude-code'), spawnFn)
    expect(facts.usageLimit).toEqual({ agent: 'claude', message: 'limit', resetAtMs: 1_900_000_000_000 })
  })

  test('a Codex session that ends at the usage limit reports the agent and the reset', async () => {
    const message = "You've hit your usage limit. Try again at Jan 5th, 2027 6:25 PM."
    const { spawnFn } = fakeSpawn([JSON.stringify({ type: 'turn.failed', error: { message } })], 1)
    const login = mkdtempSync(join(tmpdir(), 'read-only-session-login-'))
    folders.push(login)
    writeFileSync(join(login, 'auth.json'), '{}')
    const previous = process.env.CODEX_HOME
    process.env.CODEX_HOME = login
    let facts: Awaited<ReturnType<typeof startReadOnlySession>>
    try {
      facts = await startReadOnlySession(request('codex'), spawnFn)
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previous
    }
    expect(facts.usageLimit).toEqual({ agent: 'codex', message, resetAtMs: new Date(2027, 0, 5, 18, 25).getTime() })
  })

  test('an answered session reports no usage limit', async () => {
    const { spawnFn } = fakeSpawn([
      JSON.stringify({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', isUsingOverage: false, resetsAt: 1_900_000_000 }
      }),
      JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', structured_output: { ok: true } })
    ])
    const facts = await startReadOnlySession(request('claude-code'), spawnFn)
    expect(facts.hasResult).toBe(true)
    expect(facts.usageLimit).toBeUndefined()
  })

  test('a session that prints no answer has no result', async () => {
    const { spawnFn } = fakeSpawn([JSON.stringify({ type: 'result', subtype: 'success', session_id: 's' })])
    const facts = await startReadOnlySession(request('claude-code'), spawnFn)
    expect(facts.hasResult).toBe(false)
  })

  test('the environment list is the one every agent launch shares', () => {
    expect(readOnlyEnvAllowlist()).toEqual(agentEnvAllowlist())
  })

  test('the flow holds one agent step for the role and names no resume', () => {
    const flow = readOnlySessionFlow({ flowId: 'f', role: ROLE })
    expect(flow.match(/type: agent/g)).toHaveLength(1)
    expect(flow).toContain('id: f')
    expect(flow).toContain(`permission: ${ROLE}/grants.yaml`)
    expect(flow).not.toContain('resume')
  })
})
