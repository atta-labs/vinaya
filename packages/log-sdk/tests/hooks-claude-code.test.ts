import { expect, test } from 'bun:test'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../src/contract/catalogue.js'
import { traceIdFor } from '../src/contract/ids.js'
import { recordClaudeCodeHook } from '../src/hooks/claude-code.js'
import { hookRunId } from '../src/hooks/core.js'
import { createFolderSource } from '../src/reader/folder-source.js'
import { createReader } from '../src/reader/source.js'
import { connect } from '../src/writer/connect.js'
import { fixture } from './bin-fixture.js'

const sessionId = 'example-session'
const runId = hookRunId('claude-code', sessionId)

function harness() {
  const log = fixture()
  const entry = fileURLToPath(new URL('../src/bin/vinaya-log.ts', import.meta.url))
  return {
    ...log,
    rawCall: log.call,
    call: async (event: string, fields = {}, preload?: string, env = {}) => {
      const child = Bun.spawn(
        [process.execPath, ...(preload === undefined ? [] : ['--preload', preload]), entry, 'hook', 'claude-code'],
        {
          cwd: log.cwd,
          env: { ...process.env, CLAUDE_PROJECT_DIR: log.cwd, VINAYA_REPO: '', ...env },
          stdin: Buffer.from(JSON.stringify({ hook_event_name: event, session_id: sessionId, ...fields })),
          stdout: 'pipe',
          stderr: 'pipe'
        }
      )
      const [status, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
      ])
      expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: '', stderr: '' })
    },
    read: async () => createReader(createFolderSource({ folder: log.folder, runId })).readAll(),
    stateFile: join(log.folder, '.hook-state', `${runId}.json`)
  }
}

function assistant(id: string, input: number, output: number, cache: number, model?: string, creation?: number) {
  return JSON.stringify({
    type: 'assistant',
    message: {
      id,
      ...(model === undefined ? {} : { model }),
      content: 'private transcript reply',
      usage: {
        input_tokens: input,
        output_tokens: output,
        cache_read_input_tokens: cache,
        ...(creation === undefined ? {} : { cache_creation_input_tokens: creation })
      }
    }
  })
}

test('replays a Claude Code session with nested steps and an independent token total for each agent', async () => {
  const log = harness()
  const transcript = join(log.cwd, 'main.jsonl')
  const subTranscript = join(log.cwd, 'subagent.jsonl')
  const first = assistant('same-id', 10, 5, 4)
  writeFileSync(
    transcript,
    [
      first,
      first,
      assistant('second', 7, 8, 12, 'claude-main', 5),
      assistant('made-up', 0, 0, 0, '<synthetic>'),
      '{"truncated":'
    ].join('\n')
  )
  writeFileSync(subTranscript, `${assistant('same-id', 2, 3, 6, 'claude-sub')}\n`)
  const edit = {
    tool_name: 'Edit',
    tool_use_id: 'call-edit',
    agent_id: 'worker-id',
    agent_type: 'Explore',
    tool_input: { file_path: '/project/file', old_string: 'old file content\n', new_string: 'new file content\nline\n' }
  }
  const write = {
    tool_name: 'Write',
    tool_use_id: 'call-write',
    tool_input: { file_path: '/project/created', content: 'new file content\n' }
  }
  const shell = {
    tool_name: 'Bash',
    tool_use_id: 'call-shell',
    tool_input: { command: 'bun test --filter "private shell argument"', description: 'private command description' }
  }
  try {
    await log.call('SessionStart', { transcript_path: transcript, session_title: 'private title' })
    await log.call('SessionStart', { source: 'compact', transcript_path: transcript })
    await log.call('SubagentStart', { agent_id: 'worker-id', agent_type: 'Explore', transcript_path: transcript })
    await log.call('PreToolUse', edit)
    expect(readFileSync(log.stateFile, 'utf8')).not.toContain('new file content')
    await log.call('PreToolUse', write)
    await log.call('PreToolUse', shell)
    await log.call('PostToolUse', {
      ...edit,
      tool_input: {
        file_path: '/project/Meeting 議事録.md',
        old_string: 'old file content\n',
        new_string: 'new file content\n'
      },
      tool_response: { contents: 'private tool output' }
    })
    await log.call('PostToolUse', { ...write, tool_response: { exitCode: 0 } })
    await log.call('PostToolUseFailure', { ...shell, error: 'Exit code 3\nprivate error detail' })
    await log.call('SubagentStop', {
      agent_id: 'worker-id',
      agent_type: 'Explore',
      transcript_path: transcript,
      agent_transcript_path: subTranscript,
      last_assistant_message: 'private subagent reply'
    })
    await log.call('SubagentStart', { agent_id: 'missing', agent_type: 'Explore', transcript_path: transcript })
    await log.call('SubagentStop', {
      agent_id: 'missing',
      transcript_path: transcript,
      agent_transcript_path: join(log.cwd, 'missing.jsonl')
    })
    await log.call('Stop', { transcript_path: transcript, last_assistant_message: 'private main reply' })
    await log.call('SessionEnd', { transcript_path: transcript })
    await log.call('SessionEnd', { transcript_path: transcript })

    const { records, gaps } = await log.read()
    expect(gaps).toEqual([])
    expect(new Set(records.map((record) => record.traceId))).toEqual(new Set([traceIdFor(runId)]))
    const starts = records.filter((record) => record.kind === 'started')
    const spans = records.filter((record) => record.kind === 'span')
    expect(starts.filter((record) => record.name === E.runStarted)).toHaveLength(1)
    expect(spans).toHaveLength(7)
    const run = spans.find((record) => record.name === 'invoke_workflow claude-code')
    const main = spans.find((record) => record.name === 'invoke_agent main')
    const sub = spans.find((record) => record.attributes[A.agentId] === 'worker-id')
    const missing = spans.find((record) => record.attributes[A.agentId] === 'missing')
    expect(run?.parentSpanId).toBeNull()
    expect(main?.parentSpanId).toBe(run?.spanId)
    expect(sub?.parentSpanId).toBe(run?.spanId)
    expect(missing?.parentSpanId).toBe(run?.spanId)
    // The model comes from the transcript's last assistant message; a made-up placeholder names none.
    expect(main?.attributes[A.requestModel]).toBe('claude-main')
    expect(sub?.attributes[A.requestModel]).toBe('claude-sub')
    expect(missing?.attributes).not.toHaveProperty(A.requestModel)
    // Input is every input token as OpenTelemetry defines it: uncached input, cache read and cache creation added
    // together (10 + 7, 4 + 12, 5); the cache read is the cache read alone.
    expect(main?.attributes).toMatchObject({
      [A.usageInputTokens]: 38,
      [A.usageOutputTokens]: 13,
      [A.usageCacheReadInputTokens]: 16
    })
    expect(sub?.attributes).toMatchObject({
      [A.usageInputTokens]: 8,
      [A.usageOutputTokens]: 3,
      [A.usageCacheReadInputTokens]: 6
    })
    // A session run at the repository root carries `.` as its folder on every record.
    expect(records.every((record) => record.attributes[A.workFolder] === '.')).toBe(true)
    expect(missing?.attributes[A.usageUnknownReason]).toBe('unreadable_transcript')
    for (const key of [A.usageInputTokens, A.usageOutputTokens, A.usageCacheReadInputTokens]) {
      expect(missing?.attributes).not.toHaveProperty(key)
    }

    const editSpan = spans.find((record) => record.attributes[A.toolCallId] === 'call-edit')
    expect(editSpan?.parentSpanId).toBe(sub?.spanId)
    expect(editSpan?.attributes).toMatchObject({
      [A.toolName]: 'Edit',
      [A.stepKind]: 'editing',
      [A.stepTarget]: '/project/Meeting 議事録.md',
      [A.stepLinesAdded]: 1,
      [A.stepLinesRemoved]: 1
    })
    expect(editSpan?.attributes[A.errorType]).toBeUndefined()
    const writeSpan = spans.find((record) => record.attributes[A.toolCallId] === 'call-write')
    expect(writeSpan?.parentSpanId).toBe(main?.spanId)
    expect(writeSpan?.attributes).toMatchObject({
      [A.stepKind]: 'creating',
      [A.stepTarget]: '/project/created',
      [A.stepLinesAdded]: 1,
      [A.stepExitCode]: 0
    })
    const shellSpan = spans.find((record) => record.attributes[A.toolCallId] === 'call-shell')
    expect(shellSpan?.parentSpanId).toBe(main?.spanId)
    expect(shellSpan?.attributes).toMatchObject({
      [A.stepKind]: 'running tests',
      [A.stepTarget]: 'bun test',
      [A.stepExitCode]: 3,
      [A.errorType]: 'tool_failed'
    })
    for (const span of spans) {
      const started = starts.find((record) => record.spanId === span.spanId)
      expect(started?.time).toBe(span.startTime ?? '')
      expect(started?.attributes[A.parentSpanId]).toBe(span.parentSpanId ?? undefined)
    }
    const raw = readdirSync(log.folder)
      .filter((file) => file.endsWith('.jsonl'))
      .map((file) => readFileSync(join(log.folder, file), 'utf8'))
      .join('\n')
    expect(raw).not.toMatch(/private |old file content|new file content/)
    expect(JSON.parse(readFileSync(log.stateFile, 'utf8'))).toMatchObject({ run: null, agents: {}, rootWritten: true })
  } finally {
    log.clean()
  }
}, 30_000)

test('invalid inputs and unreadable state leave recordings alone', async () => {
  const log = harness()
  try {
    const malformed = log.call('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'echo secret' } })
    const unrecognized = log.call('UserPromptSubmit', { prompt: 'private prompt' })
    await Promise.all([malformed, unrecognized])
    const raw = log.call('SessionStart', { session_id: {} })
    const invalid = log.call('SessionStart', { session_id: null })
    await Promise.all([raw, invalid])
    expect((await log.read()).records).toEqual([])

    mkdirSync(join(log.folder, '.hook-state'), { recursive: true })
    writeFileSync(log.stateFile, '{"run":42,"agents":')
    const corrupt = log.rawCall(
      ['hook', 'claude-code'],
      JSON.stringify({ hook_event_name: 'SessionStart', session_id: sessionId })
    )
    expect(corrupt.exitCode).toBe(0)
    expect(corrupt.stderr.toString()).toBe('vinaya-log hook: not recorded: hook state is not valid JSON\n')
    expect(readFileSync(log.stateFile, 'utf8')).toBe('{"run":42,"agents":')
    expect((await log.read()).records).toEqual([])

    const brokenJson = log.rawCall(['hook', 'claude-code'], '{')
    expect(brokenJson.exitCode).toBe(0)
    expect(brokenJson.stdout.toString()).toBe('')
    // One line says why nothing was recorded, without quoting the input.
    expect(brokenJson.stderr.toString()).toBe('vinaya-log hook: not recorded: input is not valid JSON\n')
    const oversized = log.rawCall(
      ['hook', 'claude-code'],
      JSON.stringify({
        hook_event_name: 'SessionStart',
        session_id: 'oversized',
        unused: 'x'.repeat(8 * 1024 * 1024)
      })
    )
    expect(oversized.exitCode).toBe(0)
    expect(oversized.stdout.toString()).toBe('')
  } finally {
    log.clean()
  }
})

test('resumes the same trace and records only new main transcript usage', async () => {
  const log = harness()
  const transcript = join(log.cwd, 'main.jsonl')
  try {
    writeFileSync(transcript, `${assistant('first', 1, 2, 3)}\n`)
    await log.call('SessionStart')
    await log.call('SessionEnd', { transcript_path: transcript })
    await log.call('SessionEnd', { transcript_path: transcript })
    appendFileSync(transcript, `${assistant('second', 4, 5, 6)}\n`)
    const locks = log.stateFile.replace(/\.json$/, '.locks')
    const exited = Bun.spawn([process.execPath, '-e', ''], { stdout: 'ignore', stderr: 'ignore' })
    await exited.exited
    const stale = join(locks, [exited.pid, 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'].join('-'))
    mkdirSync(join(stale, '1'), { recursive: true })
    await log.call('SessionStart', { source: 'resume' })
    expect(readdirSync(locks)).toEqual([])
    const notebook = {
      tool_name: 'NotebookEdit',
      tool_use_id: 'notebook-call',
      tool_input: {
        notebook_path: '/project/privateSensitiveValue',
        edit_mode: 'replace',
        new_source: 'line one\nline two'
      }
    }
    const malformed = {
      tool_name: 'Read',
      tool_use_id: 'invalid-path',
      tool_input: { file_path: '/text\nprivate malformed path' }
    }
    await log.call('PreToolUse', notebook)
    await log.call('PreToolUse', malformed)
    expect(readFileSync(log.stateFile, 'utf8')).not.toContain('private malformed path')
    await log.call('PostToolUse', { ...notebook, tool_response: 'private notebook failure' })
    await log.call('PostToolUseFailure', malformed)
    await log.call('SessionEnd', { transcript_path: transcript })
    const { records, gaps } = await log.read()
    expect(gaps).toEqual([])
    expect(records.filter((r) => r.name === E.runStarted)).toHaveLength(1)
    const spans = records.filter((r) => r.kind === 'span')
    const roots = spans.filter((r) => r.name === 'invoke_workflow claude-code')
    expect(roots).toHaveLength(1)
    const agents = spans.filter((r) => r.name === 'invoke_agent main')
    expect(agents.map((r) => r.attributes[A.usageInputTokens]).sort((a, b) => Number(a) - Number(b))).toEqual([4, 10])
    expect(new Set(agents.map((r) => r.parentSpanId))).toEqual(new Set([roots[0]?.spanId ?? null]))
    const step = spans.find((r) => r.attributes[A.toolCallId] === notebook.tool_use_id)
    expect(step?.parentSpanId).toBe(agents.find((r) => r.attributes[A.usageInputTokens] === 10)?.spanId)
    expect(step?.attributes).toMatchObject({ [A.stepLinesAdded]: 2, [A.errorType]: 'tool_failed' })
    expect(step?.attributes[A.stepTarget]).toBeUndefined()
    expect(JSON.stringify(records)).not.toContain('privateSensitiveValue')
    expect(
      records.find((r) => r.attributes[A.toolCallId] === malformed.tool_use_id)?.attributes[A.stepTarget]
    ).toBeUndefined()
    expect(JSON.stringify(records)).not.toContain('private ')
  } finally {
    log.clean()
  }
}, 30_000)

test('bounds transcript reads and clears denied starts at batch and turn boundaries', async () => {
  const log = harness()
  const transcript = join(log.cwd, 'oversize.jsonl')
  const tool = (id: string) => ({ tool_name: 'Read', tool_use_id: id, tool_input: { file_path: '/project/file' } })
  try {
    writeFileSync(transcript, '')
    truncateSync(transcript, 9 * 1024 * 1024)
    await log.call('PreToolUse', tool('batch-denied'))
    await log.call('PreToolUse', tool('in-flight'))
    await log.call('PostToolBatch', { tool_calls: [tool('batch-denied')] })
    const open = () => Object.keys(JSON.parse(readFileSync(log.stateFile, 'utf8')).agents.main.steps)
    expect(open()).toEqual(['call:in-flight'])
    await log.call('PostToolUse', tool('in-flight'))
    await log.call('PreToolUse', tool('manual-denial'))
    await log.call('Stop', {})
    expect(open()).toEqual([])
    await log.call('SessionEnd', { transcript_path: transcript })
    const main = (await log.read()).records.find((r) => r.name === 'invoke_agent main')
    expect(main?.attributes[A.usageUnknownReason]).toBe('transcript_line_limit')
    expect(main?.attributes[A.usageInputTokens]).toBeUndefined()
  } finally {
    log.clean()
  }
}, 30_000)

test('bounds a stalled Git probe and records using the project directory', async () => {
  const log = harness()
  try {
    const bin = join(log.cwd, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexec /bin/sleep 5\n', { mode: 0o755 })
    const started = performance.now()
    await log.call('SessionStart', {}, undefined, { PATH: [bin, process.env.PATH].join(':') })
    expect(performance.now() - started).toBeLessThan(4500)
    expect((await log.read()).records.some((r) => r.name === E.runStarted)).toBe(true)
  } finally {
    log.clean()
  }
}, 30_000)

test('keeps completions when old pending starts leave the bounded state', async () => {
  const log = harness()
  const invoke = (event: string, index: number) =>
    recordClaudeCodeHook(
      JSON.stringify({
        hook_event_name: event,
        session_id: sessionId,
        tool_name: 'Read',
        tool_use_id: 'call-' + index,
        tool_input: { file_path: '/project/file' },
        duration_ms: 12
      }),
      () => ({ repoRoot: log.cwd })
    )
  try {
    for (let index = 0; index < 260; index += 1) await invoke('PreToolUse', index)
    expect(Object.keys(JSON.parse(readFileSync(log.stateFile, 'utf8')).agents.main.steps)).toHaveLength(256)
    await invoke('PostToolUse', 0)
    await invoke('PostToolUse', 259)
    const { records } = await log.read()
    for (const id of ['call-0', 'call-259']) {
      const start = records.find((r) => r.name === E.stepStarted && r.attributes[A.toolCallId] === id)
      const end = records.find((r) => r.kind === 'span' && r.attributes[A.toolCallId] === id)
      expect(end?.spanId).toBe(start?.spanId)
      expect(end?.attributes[A.stepTarget]).toBe('/project/file')
    }
  } finally {
    log.clean()
  }
}, 30_000)

test('checkpoints a large transcript and finishes simultaneous subagents independently', async () => {
  const log = harness()
  const transcript = join(log.cwd, 'main.jsonl')
  const a = join(log.cwd, 'a.jsonl')
  const b = join(log.cwd, 'b.jsonl')
  const padding = JSON.stringify({ type: 'user', message: 'x'.repeat(16384) }) + '\n'
  const first = assistant('shared', 4, 5, 6)
  try {
    writeFileSync(transcript, [padding.repeat(530), first, ''].join('\n'))
    writeFileSync(a, [padding.repeat(32), assistant('a', 2, 2, 2), ''].join('\n'))
    writeFileSync(b, [padding.repeat(32), assistant('b', 3, 3, 3), ''].join('\n'))
    await log.call('SessionStart')
    await log.call('Stop', { transcript_path: transcript })
    expect(JSON.parse(readFileSync(log.stateFile, 'utf8')).agents.main.progress.inputTokens).toBe(4)
    appendFileSync(transcript, [first, assistant('new', 10, 11, 12), ''].join('\n'))
    await log.call('SubagentStart', { agent_id: 'a' })
    await log.call('SubagentStart', { agent_id: 'b' })
    expect(Object.keys(JSON.parse(readFileSync(log.stateFile, 'utf8')).agents)).toEqual(['main'])
    await Promise.all([
      log.call('SessionEnd', { transcript_path: transcript }),
      log.call('SubagentStop', { agent_id: 'a', agent_transcript_path: a }),
      log.call('SubagentStop', { agent_id: 'b', agent_transcript_path: b })
    ])
    const { records, gaps } = await log.read()
    expect(gaps).toEqual([])
    const agents = records.filter((r) => r.kind === 'span' && r.name.startsWith('invoke_agent '))
    expect(agents.map((r) => r.attributes[A.usageInputTokens]).sort((a, b) => Number(a) - Number(b))).toEqual([
      4, 6, 32
    ])
  } finally {
    log.clean()
  }
}, 30_000)

test('flat cost with large prior copy and concurrent hooks in the same session', async () => {
  const log = harness()
  const preload = join(log.cwd, 'guard.ts')
  const previousCount = 5000
  const count = 20
  try {
    const seed = connect({ repoRoot: log.cwd, runId })
    try {
      for (let i = 0; i < previousCount; i += 1) seed.command.completed({ action: 'seed', result: 'ok' })
    } finally {
      await seed.shutdown()
    }
    const oldTime = new Date(0)
    const folder = realpathSync(log.folder)
    const oldFiles = readdirSync(folder).map((name) => join(folder, name))
    for (const path of oldFiles) utimesSync(path, oldTime, oldTime)
    // Trap reads of seeded segments and directory scans in the real hook processes.
    writeFileSync(
      preload,
      [
        "import { mock } from 'bun:test'",
        "import * as fs from 'node:fs'",
        'const { openSync, readFileSync, readdirSync } = fs',
        `const oldFiles = new Set(${JSON.stringify(oldFiles)})`,
        `const folder = ${JSON.stringify(folder)}`,
        'function fail(path) { console.error("Unexpected local-copy access", path); throw new Error("local-copy access") }',
        "mock.module('node:fs', () => ({ ...fs,",
        '  openSync(path, ...args) { if (oldFiles.has(path)) fail(path); return openSync(path, ...args) },',
        '  readFileSync(path, ...args) { if (oldFiles.has(path)) fail(path); return readFileSync(path, ...args) },',
        '  readdirSync(path, ...args) { if (path === folder) fail(path); return readdirSync(path, ...args) }',
        '}))',
        'if ((await import("node:fs")).readdirSync === readdirSync) throw new Error("local-copy guard was not installed")'
      ].join('\n')
    )

    const toolCall = (i: number) => ({
      tool_name: 'Read',
      tool_use_id: `call-${i}`,
      tool_input: { file_path: '/project/entry' }
    })
    // Race the very first writes to exercise both run creation and step insertion under the lock.
    await Promise.all(Array.from({ length: count }, (_, i) => log.call('PreToolUse', toolCall(i), preload)))
    const active = JSON.parse(readFileSync(log.stateFile, 'utf8'))
    expect(Object.keys(active.agents.main.steps)).toHaveLength(count)
    await Promise.all(Array.from({ length: count }, (_, i) => log.call('PostToolUse', toolCall(i), preload)))
    await log.call('SessionEnd', {}, preload)
    expect(JSON.parse(readFileSync(log.stateFile, 'utf8'))).toMatchObject({ run: null, agents: {}, rootWritten: true })

    const { records, gaps } = await log.read()
    expect(gaps).toEqual([])
    expect(records.filter((record) => record.attributes[A.action] === 'seed')).toHaveLength(previousCount)
    expect(records.filter((record) => record.name === E.runStarted)).toHaveLength(1)
    expect(records.filter((record) => record.name === E.stepStarted)).toHaveLength(count)
    const steps = records.filter((record) => record.kind === 'span' && record.name === 'execute_tool Read')
    expect(steps).toHaveLength(count)
    const main = records.find((record) => record.kind === 'span' && record.name === 'invoke_agent main')
    expect(main?.attributes[A.usageUnknownReason]).toBe('missing_transcript_path')
    expect(new Set(steps.map((record) => record.parentSpanId))).toEqual(new Set([main?.spanId ?? null]))
  } finally {
    log.clean()
  }
}, 30_000)

test('each turn end records the branch and commit once the session has committed, once each time they change', async () => {
  const log = harness()
  try {
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', ...args], { cwd: log.cwd })
      expect(result.exitCode).toBe(0)
      return result.stdout.toString().trim()
    }
    git('init', '-q', '-b', 'feature/x')
    git('config', 'user.email', 't@t')
    git('config', 'user.name', 't')
    git('commit', '-q', '--allow-empty', '-m', 'one')
    const first = git('rev-parse', 'HEAD')
    const env = { VINAYA_LOG_FORGE_SYNC: 'off' }
    await log.call('SessionStart', {}, undefined, env)
    // Nothing committed yet: no work was saved, so nothing is recorded.
    await log.call('Stop', {}, undefined, env)
    expect((await log.read()).records.some((r) => r.name === E.changeSaved)).toBe(false)
    expect(first).not.toBe('')
    // Someone else's commit arriving, as a pull or a checkout of their pull request brings it, saves nothing.
    git('-c', 'user.email=other@x', 'commit', '-q', '--allow-empty', '-m', 'theirs')
    await log.call('Stop', {}, undefined, env)
    expect((await log.read()).records.some((r) => r.name === E.changeSaved)).toBe(false)
    git('commit', '-q', '--allow-empty', '-m', 'two')
    const second = git('rev-parse', 'HEAD')
    await log.call('Stop', {}, undefined, env)
    await log.call('Stop', {}, undefined, env)
    git('switch', '-q', '-c', 'feature/y')
    await log.call('Stop', {}, undefined, env)
    // The default branch the remote names is never a pull request's head: work there records nothing.
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git('switch', '-q', '-c', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'on main')
    await log.call('Stop', {}, undefined, env)
    await log.call('SessionEnd', {}, undefined, env)
    const saved = (await log.read()).records.filter((r) => r.name === E.changeSaved)
    expect(saved.map((r) => [r.attributes[A.branch], r.attributes[A.commit]])).toEqual([
      ['feature/x', second],
      ['feature/y', second]
    ])
  } finally {
    log.clean()
  }
}, 60_000)

test('a session that began with no start commit records its own commit, though a compaction restarts it after the commit', async () => {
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
    // The session begins on a detached head, so its start reads no commit: the state the trial left, a run start
    // and no start commit.
    git('checkout', '-q', '--detach')
    const env = { VINAYA_LOG_FORGE_SYNC: 'off' }
    await log.call('SessionStart', { source: 'startup' }, undefined, env)
    expect(JSON.parse(readFileSync(log.stateFile, 'utf8')).startCommit).toBeUndefined()
    git('switch', '-q', '-c', 'feature/x')
    git('commit', '-q', '--allow-empty', '-m', 'mine')
    const mine = git('rev-parse', 'HEAD')
    // Compaction in the same turn starts the session again, after its own commit: that commit is not where it began.
    await log.call('SessionStart', { source: 'compact' }, undefined, env)
    await log.call('Stop', {}, undefined, env)
    const saved = (await log.read()).records.filter((r) => r.name === E.changeSaved)
    expect(saved.map((r) => [r.attributes[A.branch], r.attributes[A.commit]])).toEqual([['feature/x', mine]])
  } finally {
    log.clean()
  }
}, 60_000)

test('a state file an earlier hook left with a run start and no start commit still records the session’s own commit', async () => {
  const log = harness()
  try {
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', ...args], { cwd: log.cwd })
      expect(result.exitCode).toBe(0)
      return result.stdout.toString().trim()
    }
    git('init', '-q', '-b', 'feature/x')
    git('config', 'user.email', 't@t')
    git('config', 'user.name', 't')
    const env = { VINAYA_LOG_FORGE_SYNC: 'off' }
    // The run began fifty minutes ago and its start read no commit, as the trial's state files held.
    const began = Date.now() - 50 * 60_000
    await log.call('SessionStart', { source: 'startup' }, undefined, env)
    const state = JSON.parse(readFileSync(log.stateFile, 'utf8'))
    delete state.startedAt
    delete state.startCommit
    state.run = began
    state.agents.main.startTime = began
    writeFileSync(log.stateFile, JSON.stringify(state))
    git('commit', '-q', '--allow-empty', '-m', 'mine')
    const mine = git('rev-parse', 'HEAD')
    await log.call('SessionStart', { source: 'resume' }, undefined, env)
    await log.call('Stop', {}, undefined, env)
    const saved = (await log.read()).records.filter((r) => r.name === E.changeSaved)
    expect(saved.map((r) => [r.attributes[A.branch], r.attributes[A.commit]])).toEqual([['feature/x', mine]])
  } finally {
    log.clean()
  }
}, 60_000)

test('records written after a mark carry its work reference and workflow; records before it, and an unmarked run, none', async () => {
  const log = harness()
  try {
    const step = async (callId: string) => {
      const call = { tool_name: 'Read', tool_use_id: callId, tool_input: { file_path: '/tmp/x' } }
      await log.call('PreToolUse', call)
      await log.call('PostToolUse', { ...call, tool_response: {} })
    }
    await log.call('SessionStart', { source: 'startup' })
    await step('before')
    const entry = fileURLToPath(new URL('../src/bin/vinaya-log.ts', import.meta.url))
    const marked = Bun.spawnSync([process.execPath, entry, 'mark', '--work', 'acme/widgets#12', '--workflow', 'vibe'], {
      cwd: log.cwd,
      env: { ...process.env, CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_PROJECT_DIR: log.cwd, VINAYA_REPO: '' }
    })
    expect(marked.exitCode).toBe(0)
    await step('after')
    await log.call('SessionEnd')
    const { records } = await log.read()
    const stepOf = (callId: string) =>
      records.find((r) => r.kind === 'span' && r.attributes[A.toolCallId] === callId)?.attributes
    expect(stepOf('before')?.[A.workRef]).toBeUndefined()
    expect(stepOf('before')?.[A.workflowName]).toBeUndefined()
    expect(stepOf('after')?.[A.workRef]).toBe('acme/widgets#12')
    expect(stepOf('after')?.[A.workflowName]).toBe('vibe')
    const root = records.find((r) => r.kind === 'span' && r.name === 'invoke_workflow claude-code')
    expect(root?.attributes[A.workflowName]).toBe('vibe')
    expect(root?.attributes[A.processName]).toBe('claude-code')
  } finally {
    log.clean()
  }
}, 60_000)

test('a session run never marked carries no workflow', async () => {
  const log = harness()
  try {
    await log.call('SessionStart', { source: 'startup' })
    await log.call('SessionEnd')
    const { records } = await log.read()
    expect(records.length).toBeGreaterThan(0)
    expect(records.some((r) => r.attributes[A.workflowName] !== undefined)).toBe(false)
  } finally {
    log.clean()
  }
})

test('a turn that ends on a recorded branch starts the forge sync for its run, detached', async () => {
  const log = harness()
  try {
    const git = (...args: string[]) => expect(Bun.spawnSync(['git', ...args], { cwd: log.cwd }).exitCode).toBe(0)
    git('init', '-q', '-b', 'feature/x')
    git('config', 'user.email', 't@t')
    git('config', 'user.name', 't')
    git('commit', '-q', '--allow-empty', '-m', 'one')
    // A gh that only says it was asked: the sync the hook starts is the one asking.
    const bin = join(log.cwd, 'fake-bin')
    mkdirSync(bin)
    const asked = join(log.cwd, 'gh-asked')
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" >> ${asked}\nexit 1\n`, { mode: 0o755 })
    const env = { PATH: [bin, process.env.PATH].join(':'), VINAYA_REPO: 'acme/widgets', VINAYA_LOG_FORGE_SYNC: '' }
    await log.call('SessionStart', {}, undefined, env)
    git('commit', '-q', '--allow-empty', '-m', 'two')
    await log.call('Stop', {}, undefined, env)
    const deadline = Date.now() + 20_000
    while (!existsSync(asked) && Date.now() < deadline) await Bun.sleep(100)
    expect(readFileSync(asked, 'utf8')).toContain('pr list --repo acme/widgets --head feature/x')
  } finally {
    log.clean()
  }
}, 60_000)

test('a turn that ends with no git branch records none', async () => {
  const log = harness()
  try {
    await log.call('SessionStart')
    await log.call('Stop')
    await log.call('SessionEnd')
    expect((await log.read()).records.some((r) => r.name === E.changeSaved)).toBe(false)
  } finally {
    log.clean()
  }
})

test('a session run in a subfolder carries that folder, relative to the repository root, on every record', async () => {
  const log = harness()
  try {
    expect(Bun.spawnSync(['git', 'init', '-q'], { cwd: log.cwd }).exitCode).toBe(0)
    const folder = join(log.cwd, 'packages', 'app')
    mkdirSync(folder, { recursive: true })
    const transcript = join(log.cwd, 'main.jsonl')
    writeFileSync(transcript, `${assistant('only', 3, 2, 7, 'claude-main', 11)}\n`)
    const env = { CLAUDE_PROJECT_DIR: folder }
    await log.call('SessionStart', { transcript_path: transcript }, undefined, env)
    await log.call('Stop', { transcript_path: transcript }, undefined, env)
    await log.call('SessionEnd', { transcript_path: transcript }, undefined, env)
    const { records, gaps } = await log.read()
    expect(gaps).toEqual([])
    expect(records.length).toBeGreaterThan(0)
    expect(new Set(records.map((record) => record.attributes[A.workFolder]))).toEqual(new Set(['packages/app']))
    const main = records.find((r) => r.kind === 'span' && r.name === 'invoke_agent main')
    expect(main?.attributes).toMatchObject({
      [A.usageInputTokens]: 21,
      [A.usageOutputTokens]: 2,
      [A.usageCacheReadInputTokens]: 7
    })
  } finally {
    log.clean()
  }
})
