import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../src/contract/catalogue.js'
import { hookRunId } from '../src/hooks/core.js'
import { createFolderSource } from '../src/reader/folder-source.js'
import { createReader } from '../src/reader/source.js'
import { fixture } from './bin-fixture.js'

const sessionId = 'codex-session'
const runId = hookRunId('codex', sessionId)

function harness() {
  const log = fixture()
  const entry = fileURLToPath(new URL('../src/bin/vinaya-log.ts', import.meta.url))
  return {
    ...log,
    send: async (event: string, fields: Record<string, unknown> = {}, cwd = log.cwd) => {
      const child = Bun.spawn([process.execPath, entry, 'hook', 'codex'], {
        cwd,
        env: { ...process.env, VINAYA_REPO: '', VINAYA_LOG_FORGE_SYNC: 'off' },
        stdin: Buffer.from(JSON.stringify({ hook_event_name: event, session_id: sessionId, ...fields })),
        stdout: 'pipe',
        stderr: 'pipe'
      })
      const [status, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
      ])
      expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
    },
    read: async () => createReader(createFolderSource({ folder: log.folder, runId })).readAll()
  }
}

const usage = (input: number, cached: number, output: number) => ({
  status: 'completed',
  error: null,
  response_id: 'resp',
  token_usage: {
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    reasoning_output_tokens: 0,
    total_tokens: input + output
  }
})

test('replays a Codex session with nested agents, a follow-up and tokens summed per agent', async () => {
  const log = harness()
  const patch =
    '*** Begin Patch\n*** Update File: secret.ts\n@@\n-old private line\n+new private line\n+another\n*** End Patch'
  const worker = { agent_id: 'worker-1', agent_type: 'implementer' }
  const spawn = {
    tool_name: 'spawn_agent',
    tool_use_id: 'call-spawn',
    tool_input: { message: 'private task message', task_name: 'private task name' }
  }
  const followup = {
    tool_name: 'followup_task',
    tool_use_id: 'call-followup',
    tool_input: { target: 'worker-1', message: 'private fix request' }
  }
  const edit = { ...worker, tool_name: 'apply_patch', tool_use_id: 'call-patch', tool_input: patch }
  const shell = { tool_name: 'Bash', tool_use_id: 'call-shell', tool_input: { command: 'bun test private-arg' } }
  try {
    await log.send('SessionStart')
    await log.send('PreToolUse', spawn)
    await log.send('SubagentStart', { ...worker, model: 'gpt-x' })
    await log.send('PostToolUse', { ...spawn, tool_response: { agent_id: 'worker-1' } })
    await log.send('PostModelRequest', { ...worker, ...usage(100, 40, 10) })
    await log.send('PreToolUse', edit)
    await log.send('PostToolUse', { ...edit, tool_response: 'private output' })
    await log.send('PostModelRequest', { ...worker, ...usage(200, 150, 20) })
    await log.send('PostModelRequest', usage(7, 1, 3))
    await log.send('PreToolUse', shell)
    await log.send('PostToolUse', { ...shell, tool_response: { exit_code: 2 } })
    await log.send('PreToolUse', followup)
    await log.send('SubagentStart', { ...worker, model: 'gpt-x' })
    await log.send('PostToolUse', { ...followup, tool_response: {} })
    await log.send('PostModelRequest', { ...worker, ...usage(1, 0, 1) })
    await log.send('SubagentStop', { ...worker, last_assistant_message: 'private reply' })
    await log.send('SubagentStart', { agent_id: 'blind', agent_type: 'worker' })
    await log.send('PostModelRequest', {
      agent_id: 'blind',
      agent_type: 'worker',
      status: 'failed',
      error: 'x',
      response_id: null,
      token_usage: null
    })
    await log.send('PostModelRequest', { agent_id: 'blind', agent_type: 'worker', ...usage(5, 0, 5) })
    await log.send('SubagentStop', { agent_id: 'blind', agent_type: 'worker' })
    await log.send('SubagentStart', { agent_id: 'mute', agent_type: 'worker' })
    await log.send('PostModelRequest', {
      agent_id: 'mute',
      agent_type: 'worker',
      status: 'completed',
      token_usage: null
    })
    await log.send('PostModelRequest', { agent_id: 'mute', agent_type: 'worker', ...usage(5, 0, 5) })
    await log.send('SubagentStop', { agent_id: 'mute', agent_type: 'worker' })
    await log.send('Stop', { last_assistant_message: 'private main reply' })

    const { records, gaps } = await log.read()
    expect(gaps).toEqual([])
    const spans = records.filter((record) => record.kind === 'span')
    const run = spans.find((record) => record.name === 'invoke_workflow codex')
    const main = spans.find((record) => record.name === 'invoke_agent main')
    const agents = spans.filter((record) => record.attributes[A.agentId] === 'worker-1')
    const blind = spans.find((record) => record.attributes[A.agentId] === 'blind')
    const mute = spans.find((record) => record.attributes[A.agentId] === 'mute')
    expect(run?.parentSpanId).toBeNull()
    expect(main?.parentSpanId).toBe(run?.spanId)
    expect(agents).toHaveLength(1)
    expect(agents[0]?.parentSpanId).toBe(run?.spanId)
    expect(agents[0]?.attributes).toMatchObject({
      [A.requestModel]: 'gpt-x',
      [A.codingAgent]: 'codex',
      [A.usageInputTokens]: 301,
      [A.usageCacheReadInputTokens]: 190,
      [A.usageOutputTokens]: 31
    })
    expect(main?.attributes).toMatchObject({
      [A.usageInputTokens]: 7,
      [A.usageCacheReadInputTokens]: 1,
      [A.usageOutputTokens]: 3
    })
    // A session run at the repository root carries `.` as its folder on every record.
    expect(records.every((record) => record.attributes[A.workFolder] === '.')).toBe(true)
    // A failed request reports no usage and is not counted; a completed one without usage leaves it unknown.
    expect(blind?.attributes).toMatchObject({ [A.usageInputTokens]: 5, [A.usageOutputTokens]: 5 })
    expect(blind?.attributes).not.toHaveProperty(A.usageUnknownReason)
    expect(mute?.attributes[A.usageUnknownReason]).toBe('usage_not_reported')
    expect(mute?.attributes).not.toHaveProperty(A.usageInputTokens)

    const step = (id: string) => spans.find((record) => record.attributes[A.toolCallId] === id)
    expect(step('call-patch')?.parentSpanId).toBe(agents[0]?.spanId)
    expect(step('call-patch')?.attributes).toMatchObject({
      [A.stepKind]: 'editing',
      [A.stepLinesAdded]: 2,
      [A.stepLinesRemoved]: 1
    })
    expect(step('call-spawn')?.parentSpanId).toBe(main?.spanId)
    expect(step('call-followup')?.parentSpanId).toBe(main?.spanId)
    expect(step('call-shell')?.parentSpanId).toBe(main?.spanId)
    expect(step('call-shell')?.attributes).toMatchObject({
      [A.stepKind]: 'running tests',
      [A.stepTarget]: 'bun test',
      [A.stepExitCode]: 2,
      [A.errorType]: 'tool_failed'
    })
    const raw = readdirSync(log.folder)
      .filter((file) => file.endsWith('.jsonl'))
      .map((file) => readFileSync(join(log.folder, file), 'utf8'))
      .join('\n')
    expect(raw).not.toMatch(/private|secret\.ts/)
  } finally {
    log.clean()
  }
}, 60_000)

test('newer Codex tool names delegate, and an agent resumed after its end keeps naming its model', async () => {
  const log = harness()
  const worker = { agent_id: 'worker-1', agent_type: 'gsd-planner', model: 'gpt-x' }
  const spawn = { tool_name: 'collaborationspawn_agent', tool_use_id: 'call-spawn', tool_input: { message: 'm' } }
  const followup = {
    tool_name: 'collaborationfollowup_task',
    tool_use_id: 'call-followup',
    tool_input: { target: 'worker-1', message: 'm' }
  }
  const shell = { ...worker, tool_name: 'Bash', tool_use_id: 'call-shell', tool_input: { command: 'ls' } }
  try {
    await log.send('SessionStart', { model: 'gpt-main' })
    await log.send('PreToolUse', { ...spawn, model: 'gpt-main' })
    await log.send('SubagentStart', worker)
    await log.send('PostToolUse', { ...spawn, model: 'gpt-main', tool_response: {} })
    await log.send('SubagentStop', worker)
    await log.send('PreToolUse', { ...followup, model: 'gpt-main' })
    await log.send('PreToolUse', shell)
    await log.send('PostToolUse', { ...shell, tool_response: { exit_code: 0 } })
    await log.send('PostToolUse', { ...followup, model: 'gpt-main', tool_response: {} })
    await log.send('SubagentStop', worker)
    await log.send('Stop', { model: 'gpt-main' })

    const { records, gaps } = await log.read()
    expect(gaps).toEqual([])
    const spans = records.filter((record) => record.kind === 'span')
    const step = (id: string) => spans.find((record) => record.attributes[A.toolCallId] === id)
    expect(step('call-spawn')?.attributes[A.stepKind]).toBe('delegating')
    expect(step('call-followup')?.attributes[A.stepKind]).toBe('delegating')
    const stretches = spans.filter((record) => record.attributes[A.agentId] === 'worker-1')
    expect(stretches).toHaveLength(2)
    for (const stretch of stretches) {
      expect(stretch.attributes).toMatchObject({ [A.agentName]: 'gsd-planner', [A.requestModel]: 'gpt-x' })
    }
    const main = spans.find((record) => record.name === 'invoke_agent main')
    expect(main?.attributes[A.requestModel]).toBe('gpt-main')
  } finally {
    log.clean()
  }
}, 60_000)

test('Codex inputs that are not recognized leave recordings alone', async () => {
  const log = harness()
  try {
    await log.send('Unknown', { tool_name: 'Bash' })
    await log.send('PreToolUse', { session_id: '../bad', tool_name: 'Bash', tool_use_id: 'x' })
    await log.send('PostModelRequest', { agent_id: 'a/b' })
    expect(existsSync(join(log.folder, '.hook-state'))).toBe(false)
  } finally {
    log.clean()
  }
}, 30_000)

test('a Codex run marked with no session id variable carries the mark; its Superpowers task and GSD phase runs carry their workflow', async () => {
  const log = harness()
  try {
    const entry = fileURLToPath(new URL('../src/bin/vinaya-log.ts', import.meta.url))
    const { CLAUDE_CODE_SESSION_ID: _id, CLAUDE_PROJECT_DIR: _dir, ...env } = process.env
    await log.send('SessionStart', { model: 'm' })
    await log.send('UserPromptSubmit', { model: 'm' })
    const step = (id: string) => ({ tool_name: 'Bash', tool_use_id: id, tool_input: { command: 'ls' } })
    await log.send('PreToolUse', step('before'))
    await log.send('PostToolUse', { ...step('before'), tool_response: {} })
    const marked = Bun.spawnSync([process.execPath, entry, 'mark', '--work', 'acme/widgets#12', '--workflow', 'vibe'], {
      cwd: log.cwd,
      env: { ...env, VINAYA_REPO: '' }
    })
    expect({ code: marked.exitCode, stderr: marked.stderr.toString() }).toEqual({ code: 0, stderr: '' })
    await log.send('PreToolUse', step('after'))
    await log.send('PostToolUse', { ...step('after'), tool_response: {} })

    // A Superpowers plan task dispatched in the marked session is a run of its own, in the superpowers workflow.
    const implement = {
      tool_name: 'spawn_agent',
      tool_use_id: 'spawn-1',
      tool_input: { message: 'You are implementing Task 1: Do the work\nprivate body' }
    }
    await log.send('PreToolUse', implement)
    await log.send('SubagentStart', { agent_id: 'w1', agent_type: 'default', model: 'm' })
    await log.send('SubagentStop', { agent_id: 'w1', agent_type: 'default', last_assistant_message: 'done' })
    await log.send('PostToolUse', { ...implement, tool_response: { agent_id: 'w1' } })
    // A GSD phase written in is a run of its own, in the gsd workflow.
    const patch = {
      tool_name: 'apply_patch',
      tool_use_id: 'patch-1',
      tool_input: {
        command: '*** Begin Patch\n*** Add File: .planning/phases/01-text-utils/01-CONTEXT.md\n+x\n*** End Patch'
      }
    }
    await log.send('PreToolUse', patch)
    await log.send('PostToolUse', { ...patch, tool_response: {} })
    await log.send('Stop', { model: 'm' })

    const records = (await log.read()).records
    const stepOf = (id: string) => records.find((r) => r.kind === 'span' && r.attributes[A.toolCallId] === id)
    expect(stepOf('before')?.attributes[A.workRef]).toBeUndefined()
    expect(stepOf('before')?.attributes[A.workflowName]).toBeUndefined()
    expect(stepOf('after')?.attributes[A.workRef]).toBe('acme/widgets#12')
    expect(stepOf('after')?.attributes[A.workflowName]).toBe('vibe')
    const run = (id: string) => createReader(createFolderSource({ folder: log.folder, runId: id })).readAll()
    const task = (await run(`${runId}-task-1`)).records
    const phase = (await run(`${runId}-phase-1`)).records
    expect(task.length).toBeGreaterThan(0)
    expect(phase.length).toBeGreaterThan(0)
    expect(task.every((r) => r.attributes[A.workflowName] === 'superpowers')).toBe(true)
    expect(phase.every((r) => r.attributes[A.workflowName] === 'gsd')).toBe(true)
    expect(task.every((r) => r.attributes[A.workRef] === 'Task 1')).toBe(true)
  } finally {
    log.clean()
  }
}, 60_000)

test('a Codex session that began with no start commit records its own commit, though a prompt starts it again after the commit', async () => {
  const log = harness()
  try {
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', ...args], { cwd: log.cwd })
      expect(result.exitCode).toBe(0)
      return result.stdout.toString().trim()
    }
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 't@t')
    git('config', 'user.name', 't')
    git('commit', '-q', '--allow-empty', '-m', 'base')
    // On a detached head the session's start reads no commit: a run start and no start commit, as the trial left.
    git('checkout', '-q', '--detach')
    await log.send('SessionStart', { model: 'm' })
    await log.send('UserPromptSubmit', { model: 'm' })
    git('switch', '-q', '-c', 'feature/x')
    git('commit', '-q', '--allow-empty', '-m', 'mine')
    const mine = git('rev-parse', 'HEAD')
    // A prompt sent while the turn works starts the session again after its own commit: not where it began.
    await log.send('UserPromptSubmit', { model: 'm' })
    await log.send('Stop', { model: 'm' })
    const saved = (await log.read()).records.filter((r) => r.name === E.changeSaved)
    expect(saved.map((r) => [r.attributes[A.branch], r.attributes[A.commit]])).toEqual([['feature/x', mine]])
  } finally {
    log.clean()
  }
}, 60_000)

test('each Codex turn end records the branch and commit once the session has committed, once each time they change', async () => {
  const log = harness()
  try {
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', ...args], { cwd: log.cwd })
      expect(result.exitCode).toBe(0)
      return result.stdout.toString().trim()
    }
    git('init', '-q', '-b', 'feature/y')
    git('config', 'user.email', 't@t')
    git('config', 'user.name', 't')
    git('commit', '-q', '--allow-empty', '-m', 'one')
    const first = git('rev-parse', 'HEAD')
    // A turn that commits nothing saved nothing.
    await log.send('UserPromptSubmit', { model: 'm' })
    await log.send('Stop', { model: 'm' })
    expect((await log.read()).records.some((r) => r.name === E.changeSaved)).toBe(false)
    // A turn that commits inside it, as `codex exec` does, records the commit at its end.
    await log.send('UserPromptSubmit', { model: 'm' })
    expect(first).not.toBe('')
    git('commit', '-q', '--allow-empty', '-m', 'two')
    const second = git('rev-parse', 'HEAD')
    await log.send('Stop', { model: 'm' })
    await log.send('UserPromptSubmit', { model: 'm' })
    await log.send('Stop', { model: 'm' })
    // Every Codex turn is a run of its own: a branch made in a later turn on the session's earlier commit still counts.
    await Bun.sleep(61_500)
    git('switch', '-q', '-c', 'feature/z')
    await log.send('UserPromptSubmit', { model: 'm' })
    await log.send('Stop', { model: 'm' })
    const saved = (await log.read()).records.filter((r) => r.name === E.changeSaved)
    expect(saved.map((r) => [r.attributes[A.branch], r.attributes[A.commit]])).toEqual([
      ['feature/y', second],
      ['feature/z', second]
    ])
  } finally {
    log.clean()
  }
}, 120_000)

test('a Codex session run in a subfolder carries that folder on every record, its token figures as Codex reports them', async () => {
  const log = harness()
  try {
    expect(Bun.spawnSync(['git', 'init', '-q'], { cwd: log.cwd }).exitCode).toBe(0)
    const folder = join(log.cwd, 'apps', 'web')
    mkdirSync(folder, { recursive: true })
    await log.send('SessionStart', {}, folder)
    await log.send('PostModelRequest', usage(40, 30, 6), folder)
    await log.send('Stop', {}, folder)
    const { records, gaps } = await log.read()
    expect(gaps).toEqual([])
    expect(records.length).toBeGreaterThan(0)
    expect(new Set(records.map((record) => record.attributes[A.workFolder]))).toEqual(new Set(['apps/web']))
    const main = records.find((r) => r.kind === 'span' && r.name === 'invoke_agent main')
    // Codex's input already counts its cached input, so nothing is added to it.
    expect(main?.attributes).toMatchObject({
      [A.usageInputTokens]: 40,
      [A.usageCacheReadInputTokens]: 30,
      [A.usageOutputTokens]: 6
    })
  } finally {
    log.clean()
  }
})
