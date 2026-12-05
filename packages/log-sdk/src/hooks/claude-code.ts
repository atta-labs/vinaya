import { homedir } from 'node:os'
import { redact } from '../contract/redact.js'
import { hookRunId, type StepDetails, withHookSession } from './core.js'
import { object, transcriptUsage, wholeNumber } from './transcript.js'

const host = { name: 'claude-code', provider: 'anthropic' }

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function name(value: unknown): string | undefined {
  const candidate = text(value)
  return candidate !== undefined && /^[a-zA-Z0-9_.:-]{1,200}$/.test(candidate) ? candidate : undefined
}

function lineCount(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  if (value === '') return 0
  const lines = value.split(/\r\n|\r|\n/)
  return lines.length - (lines.at(-1) === '' ? 1 : 0)
}

const kinds = new Map<string, StepDetails['kind']>([
  ['Read', 'reading'],
  ['Glob', 'searching'],
  ['Grep', 'searching'],
  ['Edit', 'editing'],
  ['MultiEdit', 'editing'],
  ['Write', 'creating'],
  ['NotebookEdit', 'editing'],
  ['Agent', 'delegating'],
  ['Task', 'delegating'],
  ['Workflow', 'delegating'],
  ['Skill', 'skill'],
  ['WebFetch', 'fetching'],
  ['WebSearch', 'searching'],
  ['Bash', 'running'],
  ['PowerShell', 'running']
])

const shellTools = new Set(['Bash', 'PowerShell'])

// Shell arguments can carry inline scripts, file contents, or prompts.
function commandName(value: unknown): string | undefined {
  const words = text(value)
    ?.trim()
    .match(/^([\w./-]+)(?:\s+([\w-]+))?(?=\s|$)/)
  const command = words?.[1]
  if (command === undefined) return undefined
  const subcommand = words?.[2]
  if (/^(bun|npm|pnpm|yarn)$/.test(command) && subcommand === 'test') return `${command} test`
  return command
}

function editCounts(input: Record<string, unknown>): Pick<StepDetails, 'linesAdded' | 'linesRemoved'> {
  return { linesAdded: lineCount(input.new_string), linesRemoved: lineCount(input.old_string) }
}

function multiEditCounts(value: unknown): Pick<StepDetails, 'linesAdded' | 'linesRemoved'> {
  if (!Array.isArray(value) || value.length === 0) return {}
  let linesAdded = 0
  let linesRemoved = 0
  for (const entry of value) {
    const edit = object(entry)
    if (edit === undefined) return {}
    const counts = editCounts(edit)
    if (counts.linesAdded === undefined || counts.linesRemoved === undefined) return {}
    linesAdded += counts.linesAdded
    linesRemoved += counts.linesRemoved
  }
  return { linesAdded, linesRemoved }
}

function describeStep(tool: string, callId: string, input: Record<string, unknown>): StepDetails {
  let kind = kinds.get(tool) ?? 'tool request'
  let target: string | undefined
  let counts: Pick<StepDetails, 'linesAdded' | 'linesRemoved'> = {}
  if (shellTools.has(tool)) {
    target = commandName(input.command)
    if (target === 'git') kind = 'git'
    if (target === 'gh') kind = 'GitHub'
    if (target?.endsWith(' test')) kind = 'running tests'
  } else if (kind === 'reading' || kind === 'editing' || kind === 'creating') {
    target = text(tool === 'NotebookEdit' ? input.notebook_path : input.file_path)
    if (tool === 'Write') counts = { linesAdded: lineCount(input.content) }
    if (tool === 'Edit') counts = editCounts(input)
    if (tool === 'MultiEdit') counts = multiEditCounts(input.edits)
    if (tool === 'NotebookEdit' && input.edit_mode === 'insert') counts = { linesAdded: lineCount(input.new_source) }
  } else if (tool === 'Glob' || tool === 'Grep') {
    target = text(input.path)
  }
  return { tool, callId, kind, target: target === undefined ? undefined : redact(target, homedir()), ...counts }
}

function resultOf(event: string, hook: Record<string, unknown>, tool: string) {
  const response = object(hook.tool_response)
  let exitCode = wholeNumber(response?.exit_code) ?? wholeNumber(response?.exitCode)
  if (exitCode === undefined && shellTools.has(tool)) {
    const message = text(hook.error) ?? text(hook.tool_response)
    const code = message?.match(/^Exit code (-?\d+)(?:\r?\n|$)/)?.[1]
    if (code !== undefined) exitCode = wholeNumber(Number(code))
  }
  const failed =
    event !== 'PostToolUse' ||
    response?.isError === true ||
    response?.interrupted === true ||
    (exitCode !== undefined && exitCode !== 0)
  return { exitCode, errorType: failed ? 'tool_failed' : undefined }
}

const events = new Set([
  'SessionStart',
  'SessionEnd',
  'SubagentStart',
  'SubagentStop',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionDenied'
])

type Location = { repoRoot: string; repository?: string }

export async function recordClaudeCodeHook(input: string, location: () => Location): Promise<void> {
  const hook = object(JSON.parse(input))
  if (hook === undefined) return
  const event = text(hook.hook_event_name)
  const sessionId = name(hook.session_id)
  if (event === undefined || !events.has(event) || sessionId === undefined) return

  const agentId = name(hook.agent_id)
  if (hook.agent_id !== undefined && agentId === undefined) return
  if ((event === 'SubagentStart' || event === 'SubagentStop') && agentId === undefined) return
  const seat = name(hook.agent_type) ?? (agentId === undefined ? 'main' : 'subagent')
  const runId = hookRunId(host.name, sessionId)
  if (event === 'SessionStart') {
    await withHookSession(runId, location(), host, (session) => {
      session.startAgent(undefined, seat, name(hook.model))
    })
    return
  }
  if (event === 'SessionEnd') {
    await withHookSession(runId, location(), host, (session) => {
      return session.endRun(() => transcriptUsage(text(hook.transcript_path)))
    })
    return
  }
  if (event === 'SubagentStart') {
    await withHookSession(runId, location(), host, (session) => session.startAgent(agentId, seat))
    return
  }
  if (event === 'SubagentStop') {
    await withHookSession(runId, location(), host, (session) => {
      return session.endAgent(agentId, () => transcriptUsage(text(hook.agent_transcript_path)))
    })
    return
  }

  const tool = name(hook.tool_name)
  const callId = name(hook.tool_use_id)
  const toolInput = object(hook.tool_input)
  if (tool === undefined || callId === undefined || toolInput === undefined) return
  await withHookSession(runId, location(), host, (session) => {
    if (event === 'PreToolUse') {
      const details = describeStep(tool, callId, toolInput)
      session.startAgent(agentId, seat)
      session.startStep(agentId, details)
    } else {
      const { errorType, exitCode } = resultOf(event, hook, tool)
      session.endStep(agentId, tool, callId, errorType, exitCode)
    }
  })
}
