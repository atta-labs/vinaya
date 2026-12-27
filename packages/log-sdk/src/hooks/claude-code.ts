import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { redact } from '../contract/redact.js'
import { checkedOut } from './branch.js'
import { hookRunId, type StepDetails, withHookSession } from './core.js'
import { briefTask, claudeDispatch, superpowersVersion } from './superpowers.js'
import { object, transcriptUsage, wholeNumber } from './transcript.js'

const host = { name: 'claude-code', provider: 'anthropic' }
const transcriptBudgetMs = 450

export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function name(value: unknown): string | undefined {
  const candidate = text(value)
  return candidate !== undefined && /^[a-zA-Z0-9_.:-]{1,200}$/.test(candidate) ? candidate : undefined
}

export function fileTarget(value: unknown): string | undefined {
  const candidate = text(value)
  if (
    candidate === undefined ||
    candidate.length > 400 ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(candidate) ||
    !(posix.isAbsolute(candidate) || (/^(?:[A-Za-z]:|\\\\)/.test(candidate) && win32.isAbsolute(candidate)))
  )
    return undefined
  return redact(candidate, homedir())
}

export function lineCount(value: unknown): number | undefined {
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
const dispatchTools = new Set(['Agent', 'Task'])

// Shell arguments can carry inline scripts, file contents, or prompts.
export function commandName(value: unknown): string | undefined {
  const words = text(value)
    ?.trim()
    .match(/^([\w./-]+)(?:\s+([\w-]+))?(?=\s|$)/)
  const command = words?.[1]
  if (command === undefined || command.length > 200) return undefined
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

function describeStep(tool: string, callId: string, input: Record<string, unknown>, completed: boolean): StepDetails {
  let kind = kinds.get(tool) ?? 'tool request'
  let target: string | undefined
  let counts: Pick<StepDetails, 'linesAdded' | 'linesRemoved'> = {}
  if (shellTools.has(tool)) {
    target = commandName(input.command)
    if (target === 'git') kind = 'git'
    if (target === 'gh') kind = 'GitHub'
    if (target?.endsWith(' test')) kind = 'running tests'
  } else if (kind === 'reading' || kind === 'editing' || kind === 'creating') {
    if (completed) target = fileTarget(tool === 'NotebookEdit' ? input.notebook_path : input.file_path)
    if (tool === 'Write') counts = { linesAdded: lineCount(input.content) }
    if (tool === 'Edit') counts = editCounts(input)
    if (tool === 'MultiEdit') counts = multiEditCounts(input.edits)
    if (tool === 'NotebookEdit' && input.edit_mode !== 'delete') counts = { linesAdded: lineCount(input.new_source) }
  } else if (completed && (tool === 'Glob' || tool === 'Grep')) {
    target = fileTarget(input.path)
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
    typeof hook.tool_response === 'string' ||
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
  'PostToolBatch',
  'Stop',
  'StopFailure',
  'PermissionDenied'
])

type Location = { repoRoot: string; repository?: string; folder?: string }

/**
 * What a hook leaves for the caller at the end of the session's own turn, for the forge sync: the run whose turn ended,
 * and whether to start it for that run, because it recorded a branch or is marked with work and the forge is due to
 * be asked if that work ended. A subagent's turn leaves nothing.
 */
export type HookOutcome = { turnEnded: string; onBranch: boolean } | undefined

export async function recordClaudeCodeHook(input: string, location: () => Location): Promise<HookOutcome> {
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
  const directory = location()
  const transcriptPath = text(agentId === undefined ? hook.transcript_path : hook.agent_transcript_path)
  const deadline = performance.now() + transcriptBudgetMs
  const transcript =
    transcriptPath === undefined
      ? {}
      : {
          transcript: (offset: number, progress?: Parameters<typeof transcriptUsage>[3]) =>
            transcriptUsage(transcriptPath, deadline, offset, progress)
        }
  if (event === 'SessionStart') {
    const checked = checkedOut(directory.repoRoot)
    await withHookSession(
      runId,
      directory,
      host,
      (session) => {
        session.noteStart(checked)
        session.startAgent(undefined, seat, name(hook.model))
      },
      { resume: hook.source === 'resume', live: true }
    )
    return
  }
  if (event === 'SessionEnd') {
    const checked = checkedOut(directory.repoRoot)
    let branch: string | undefined
    await withHookSession(
      runId,
      directory,
      host,
      (session, usage, model) => {
        session.gsdScan(directory.repoRoot)
        session.noteBranch(checked)
        branch = session.branch
        session.endRun(usage, model)
      },
      {
        end: true,
        live: false,
        transcript: (offset, progress) => transcriptUsage(text(hook.transcript_path), deadline, offset, progress)
      }
    )
    return agentId === undefined ? { turnEnded: runId, onBranch: branch !== undefined } : undefined
  }
  if (event === 'SubagentStart') {
    await withHookSession(runId, directory, host, (session) => session.startAgent(agentId, seat), { agentId })
    return
  }
  if (event === 'SubagentStop') {
    await withHookSession(
      runId,
      directory,
      host,
      (session, usage, model) => {
        session.seatByReply(agentId, text(hook.last_assistant_message))
        session.concludeReview(agentId, text(hook.last_assistant_message))
        session.gsdScan(directory.repoRoot)
        session.endAgent(agentId, usage, model)
      },
      {
        end: true,
        agentId,
        transcript: (offset, progress) => transcriptUsage(transcriptPath, deadline, offset, progress)
      }
    )
    return
  }
  if (event === 'Stop' || event === 'StopFailure') {
    const checked = agentId === undefined ? checkedOut(directory.repoRoot) : undefined
    let sync = false
    await withHookSession(
      runId,
      directory,
      host,
      (session) => {
        session.clearSteps(agentId)
        if (agentId !== undefined) return
        session.gsdScan(directory.repoRoot)
        session.noteBranch(checked)
        sync = session.markCheckDue() || session.branch !== undefined
      },
      { agentId, ...transcript, ...(agentId === undefined ? { live: true } : {}) }
    )
    return agentId === undefined ? { turnEnded: runId, onBranch: sync } : undefined
  }
  if (event === 'PostToolBatch') {
    if (!Array.isArray(hook.tool_calls)) return
    const calls = hook.tool_calls.flatMap((call) => {
      const id = name(object(call)?.tool_use_id)
      return id === undefined ? [] : [id]
    })
    if (calls.length > 0)
      await withHookSession(runId, directory, host, (session) => session.clearSteps(agentId, calls), {
        agentId,
        ...transcript
      })
    return
  }

  const tool = name(hook.tool_name)
  const callId = name(hook.tool_use_id)
  const toolInput = object(hook.tool_input)
  if (tool === undefined || callId === undefined || toolInput === undefined) return
  let sync = false
  await withHookSession(
    runId,
    directory,
    host,
    (session) => {
      const dispatching = agentId === undefined && dispatchTools.has(tool)
      if (event === 'PreToolUse') {
        if (dispatching) session.dispatched(callId, claudeDispatch(toolInput))
        session.startAgent(agentId, seat)
        session.noteSuperpowersVersion(superpowersVersion(tool, toolInput, directory.repoRoot))
        session.bindBrief(agentId, briefTask(toolInput, directory.repoRoot))
        session.gsdTouched(agentId, tool, toolInput, directory.repoRoot, false)
        if (tool === 'SubagentHandback') session.noteReply(agentId, text(toolInput.message))
        session.startStep(agentId, { tool, callId, kind: kinds.get(tool) ?? 'tool request' })
      } else {
        if (dispatching) session.dispatchEnded(callId)
        const { errorType, exitCode } = resultOf(event, hook, tool)
        const details = describeStep(tool, callId, toolInput, errorType === undefined)
        const duration = wholeNumber(hook.duration_ms)
        if (event !== 'PermissionDenied') session.startAgent(agentId, seat)
        session.gsdTouched(agentId, tool, toolInput, directory.repoRoot, true)
        session.endStep(
          agentId,
          details,
          errorType,
          exitCode,
          duration !== undefined && duration >= 0 ? duration : undefined
        )
      }
      sync = session.markCheckDue()
    },
    { agentId, ...transcript }
  )
  return sync ? { turnEnded: runId, onBranch: true } : undefined
}
