import { checkedOut } from './branch.js'
import { commandName, type HookOutcome, name, text } from './claude-code.js'
import { hookRunId, type StepDetails, withHookSession } from './core.js'
import { briefTask, codexDispatch, superpowersVersion } from './superpowers.js'
import { object, wholeNumber } from './transcript.js'

const host = { name: 'codex', provider: 'openai' }

const kinds = new Map<string, StepDetails['kind']>([
  ['apply_patch', 'editing'],
  ['spawn_agent', 'delegating'],
  ['followup_task', 'delegating'],
  ['Bash', 'running']
])

/**
 * Codex names its multi-agent tools under a `collaboration` namespace (`collaborationspawn_agent`) in newer
 * releases and bare (`spawn_agent`) in older ones; both mean the same tool.
 */
export function baseTool(tool: string): string {
  return tool.startsWith('collaboration') ? tool.slice('collaboration'.length) : tool
}

const events = new Set([
  'SessionStart',
  'UserPromptSubmit',
  'SubagentStart',
  'SubagentStop',
  'PreToolUse',
  'PostToolUse',
  'PostModelRequest',
  'Stop'
])

// The patch text is the only place the edit's size lives; only its added and removed line counts are kept.
function patchCounts(input: unknown): Pick<StepDetails, 'linesAdded' | 'linesRemoved'> {
  const record = object(input)
  const patch =
    typeof input === 'string' ? input : (text(record?.input) ?? text(record?.patch) ?? text(record?.command))
  if (patch === undefined) return {}
  let linesAdded = 0
  let linesRemoved = 0
  for (const line of patch.split(/\r\n|\r|\n/)) {
    if (line.startsWith('***')) continue
    if (line.startsWith('+')) linesAdded += 1
    else if (line.startsWith('-')) linesRemoved += 1
  }
  return { linesAdded, linesRemoved }
}

function describeStep(tool: string, callId: string, input: unknown): StepDetails {
  let kind = kinds.get(baseTool(tool)) ?? 'tool request'
  let target: string | undefined
  let counts: Pick<StepDetails, 'linesAdded' | 'linesRemoved'> = {}
  if (tool === 'Bash') {
    target = commandName(object(input)?.command)
    if (target === 'git') kind = 'git'
    if (target === 'gh') kind = 'GitHub'
    if (target?.endsWith(' test')) kind = 'running tests'
  } else if (tool === 'apply_patch') {
    counts = patchCounts(input)
  }
  return { tool, callId, kind, ...(target === undefined ? {} : { target }), ...counts }
}

function failure(response: unknown): { exitCode?: number; errorType?: string } {
  const record = object(response)
  const exitCode = wholeNumber(record?.exit_code) ?? wholeNumber(record?.exitCode)
  const failed = record?.isError === true || (exitCode !== undefined && exitCode !== 0)
  return { ...(exitCode === undefined ? {} : { exitCode }), ...(failed ? { errorType: 'tool_failed' } : {}) }
}

function requestTokens(value: unknown): { input: number; output: number; cached: number } | undefined {
  const usage = object(value)
  const input = wholeNumber(usage?.input_tokens)
  const output = wholeNumber(usage?.output_tokens)
  const cached = wholeNumber(usage?.cached_input_tokens)
  if (input === undefined || output === undefined || cached === undefined) return undefined
  if (input < 0 || output < 0 || cached < 0) return undefined
  return { input, output, cached }
}

type Location = { repoRoot: string; repository?: string; folder?: string }

export async function recordCodexHook(input: string, location: () => Location): Promise<HookOutcome> {
  const hook = object(JSON.parse(input))
  if (hook === undefined) return
  const event = text(hook.hook_event_name)
  const sessionId = name(hook.session_id)
  if (event === undefined || !events.has(event) || sessionId === undefined) return

  const agentId = name(hook.agent_id)
  if (hook.agent_id !== undefined && agentId === undefined) return
  if ((event === 'SubagentStart' || event === 'SubagentStop') && agentId === undefined) return
  const seat = name(hook.agent_type) ?? (agentId === undefined ? 'main' : 'subagent')
  // Every Codex hook names the model, so an agent resumed after its end keeps naming it.
  const model = name(hook.model)
  const runId = hookRunId(host.name, sessionId)
  const directory = location()

  if (event === 'SessionStart' || event === 'UserPromptSubmit') {
    if (agentId !== undefined) return
    const checked = checkedOut(directory.repoRoot)
    await withHookSession(
      runId,
      directory,
      host,
      (session) => {
        session.noteStart(checked)
        session.startAgent(undefined, seat, model)
      },
      // A Codex session is live once a prompt starts its turn: a session that has only started is not working yet.
      { resume: true, ...(event === 'UserPromptSubmit' ? { live: true } : {}) }
    )
    return
  }
  if (event === 'SubagentStart') {
    await withHookSession(runId, directory, host, (session) => session.startAgent(agentId, seat, model), {
      agentId
    })
    return
  }
  if (event === 'SubagentStop') {
    await withHookSession(
      runId,
      directory,
      host,
      (session) => {
        session.seatByReply(agentId, text(hook.last_assistant_message))
        session.concludeReview(agentId, text(hook.last_assistant_message))
        session.gsdScan(directory.repoRoot)
        session.endAgent(agentId, session.summedUsage(agentId))
      },
      {
        end: true,
        agentId
      }
    )
    return
  }
  if (event === 'Stop') {
    if (agentId !== undefined) return
    const checked = checkedOut(directory.repoRoot)
    let sync = false
    await withHookSession(
      runId,
      directory,
      host,
      (session) => {
        session.gsdScan(directory.repoRoot)
        session.noteBranch(checked)
        sync = session.markCheckDue() || session.branch !== undefined
        session.endRun(session.summedUsage(undefined))
      },
      { end: true, live: false }
    )
    return { turnEnded: runId, onBranch: sync }
  }
  if (event === 'PostModelRequest') {
    await withHookSession(
      runId,
      directory,
      host,
      (session) => {
        // A request after an agent's end must not open a new span; only the main thread starts here.
        if (agentId === undefined) session.startAgent(agentId, seat, model)
        const tokens = requestTokens(hook.token_usage)
        // A request Codex reports as failed or cancelled carries no usage and is not counted; a completed
        // request without usage still leaves the agent's usage unknown.
        if (tokens === undefined && (hook.status === 'failed' || hook.status === 'cancelled')) return
        session.addUsage(agentId, tokens)
      },
      { agentId }
    )
    return
  }

  const tool = name(hook.tool_name)
  const callId = name(hook.tool_use_id)
  if (tool === undefined || callId === undefined) return
  let sync = false
  await withHookSession(
    runId,
    directory,
    host,
    (session) => {
      const dispatching = agentId === undefined && baseTool(tool) === 'spawn_agent'
      if (event === 'PreToolUse' && dispatching)
        session.dispatched(callId, codexDispatch(object(hook.tool_input) ?? {}))
      if (event !== 'PreToolUse' && dispatching) session.dispatchEnded(callId)
      session.startAgent(agentId, seat, model)
      if (event === 'PreToolUse')
        session.noteSuperpowersVersion(superpowersVersion(tool, hook.tool_input, directory.repoRoot))
      session.bindBrief(agentId, briefTask(hook.tool_input, directory.repoRoot))
      session.gsdTouched(agentId, tool, hook.tool_input, directory.repoRoot, event !== 'PreToolUse')
      if (event === 'PreToolUse') {
        session.startStep(agentId, { tool, callId, kind: kinds.get(baseTool(tool)) ?? 'tool request' })
      } else {
        const { errorType, exitCode } = failure(hook.tool_response)
        session.endStep(agentId, describeStep(tool, callId, hook.tool_input), errorType, exitCode)
      }
      sync = session.markCheckDue()
    },
    { agentId }
  )
  return sync ? { turnEnded: runId, onBranch: true } : undefined
}
