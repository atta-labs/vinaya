import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadRoleContract, READ_ONLY_COMMANDS } from '@harness/kernel/adapters/agents/manifest'
import { agentEnvAllowlist } from '@harness/kernel/adapters/agents/launch-env'
import { LESSONS_CONTRACT } from '../lessons/find'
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

  test('reads how long a Claude Code session ran and its tokens from its output', async () => {
    const result = {
      type: 'result',
      subtype: 'success',
      session_id: 's',
      structured_output: { ok: true },
      usage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 5, cache_creation_input_tokens: 3 }
    }
    const { spawnFn } = fakeSpawn([JSON.stringify(result)])
    const facts = await startReadOnlySession(request('claude-code'), spawnFn)
    // Input counts the cache read and the cache creation; the cache read stays apart too.
    expect(facts.usage).toEqual({ inputTokens: 19, outputTokens: 7, cacheReadInputTokens: 5 })
    expect(facts.durationMs).toBeGreaterThanOrEqual(0)
  })

  test('leaves out the cache figure a Claude Code session did not report', async () => {
    const { spawnFn } = fakeSpawn([
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        session_id: 's',
        structured_output: { ok: true },
        usage: { input_tokens: 11, output_tokens: 7 }
      })
    ])
    const facts = await startReadOnlySession(request('claude-code'), spawnFn)
    expect(facts.usage).toEqual({ inputTokens: 11, outputTokens: 7 })
  })

  test('reads how long a Codex session ran and its tokens, leaving out what it did not report', async () => {
    const login = mkdtempSync(join(tmpdir(), 'read-only-session-login-'))
    folders.push(login)
    writeFileSync(join(login, 'auth.json'), '{}')
    const previous = process.env.CODEX_HOME
    process.env.CODEX_HOME = login
    const run = async (usage: object | undefined) => {
      const { spawnFn } = fakeSpawn([
        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"ok":true}' } }),
        JSON.stringify({ type: 'turn.completed', ...(usage === undefined ? {} : { usage }) })
      ])
      return startReadOnlySession(request('codex'), spawnFn)
    }
    try {
      const full = await run({ input_tokens: 20, output_tokens: 4, cached_input_tokens: 8 })
      expect(full.usage).toEqual({ inputTokens: 20, outputTokens: 4, cacheReadInputTokens: 8 })
      expect(full.durationMs).toBeGreaterThanOrEqual(0)
      expect((await run({ input_tokens: 20, output_tokens: 4 })).usage).toEqual({ inputTokens: 20, outputTokens: 4 })
      expect(await run(undefined)).not.toHaveProperty('usage')
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previous
    }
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

/** What the files a start wrote for its agent still deny: each is `true` only when they refuse it outright. */
function denied(agent: ReadOnlySessionAgent, generated: string) {
  const text = (name: string) => readFileSync(join(generated, name), 'utf8')
  const hook = JSON.parse(/^const policy = (\{.*\})$/m.exec(text('hooks/pre-tool-use.mjs'))?.[1] ?? 'null')
  if (agent === 'claude-code') {
    const { permissions, sandbox } = JSON.parse(text('role-settings.json'))
    const refuses = (tool: string) =>
      permissions.deny.includes(tool) && !permissions.allow.some((rule: string) => rule.split('(')[0] === tool)
    return {
      commands: refuses('Bash') && sandbox.enabled === true && sandbox.allowUnsandboxedCommands === false,
      writes: ['Write', 'Edit', 'NotebookEdit'].every(refuses) && sandbox.filesystem.allowWrite.length === 0,
      network: ['WebFetch', 'WebSearch'].every(refuses) && sandbox.network.allowedDomains.length === 0
    }
  }
  const config = Bun.TOML.parse(text('config.toml')) as {
    sandbox_mode?: string
    web_search: string
    features: { network_proxy: { domains?: Record<string, string> } }
  }
  // Codex reads through its shell, so no command of its own means: the reading commands and nothing else.
  const readingOnly = READ_ONLY_COMMANDS.map((command) => `Bash(${command}:*)`)
  return {
    commands: hook.shellDefaultAllow === false && JSON.stringify(hook.shellAllow) === JSON.stringify(readingOnly),
    writes: config.sandbox_mode === 'read-only' && hook.writableRoots.length === 0 && hook.tools.apply_patch === 'deny',
    network: config.web_search === 'disabled' && Object.keys(config.features.network_proxy.domains ?? {}).length === 0
  }
}

/** Starts the lessons session under `contract` and reads back what its launch really wrote. */
async function startedUnder(agent: ReadOnlySessionAgent, contract: ReadOnlySessionRequest['contract']) {
  const input = { ...request(agent), contract, role: contract.role }
  const login = mkdtempSync(join(tmpdir(), 'read-only-session-login-'))
  folders.push(login)
  writeFileSync(join(login, 'auth.json'), '{}')
  const previous = process.env.CODEX_HOME
  process.env.CODEX_HOME = login
  try {
    await startReadOnlySession(input, fakeSpawn([]).spawnFn)
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previous
  }
  return denied(agent, join(input.scratch, 'generated'))
}

describe('the lessons session is held to reading', () => {
  const held = { commands: true, writes: true, network: true }
  const allowing = (capabilities: Partial<ReadOnlySessionRequest['contract']['capabilities']>) => ({
    ...LESSONS_CONTRACT,
    capabilities: { ...LESSONS_CONTRACT.capabilities, ...capabilities }
  })
  for (const agent of ['claude-code', 'codex'] as const) {
    test(`${agent}: commands, writes and the network are each denied`, async () => {
      expect(await startedUnder(agent, LESSONS_CONTRACT)).toEqual(held)
    })

    test(`${agent}: a role that allows any one of them is seen`, async () => {
      const commands = allowing({ run_commands: { default: 'allow', allow: [], deny: [] } })
      expect((await startedUnder(agent, commands)).commands).toBe(false)
      // The grant's own spelling of the scratch folder, which the launch resolves.
      const writes = allowing({ write_files: [['$', '{SCRATCH}'].join('')] })
      expect((await startedUnder(agent, writes)).writes).toBe(false)
      const network = allowing({ network: ['example.com'] })
      expect((await startedUnder(agent, network)).network).toBe(false)
    })
  }
})
