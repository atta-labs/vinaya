/**
 * One fresh read-only agent session over a folder the caller hands in.
 *
 * The session runs one agent step, as a single-step flow, on a chosen agent
 * (Claude Code or Codex), under the capability contract the caller supplies as a
 * value. What it may read and do is bounded by that contract's grants (read-only
 * tools, no shell, no network) and by its working directory, the folder it is
 * handed. It starts exactly one session, never resumes one and never retries.
 * No loop, driver, watcher or pause is involved, and no case repository,
 * developer-tools bridge or container login.
 *
 * Claude logs in from the caller's own login (its subscription token when set,
 * else its home); Codex from the copy of the caller's login the role launcher
 * stages. The environment the agent sees is the one list every agent launch
 * shares. The caller keeps the prompt, the answer's schema and the
 * classification of what the session showed.
 */

import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentEnvAllowlist } from '@harness/kernel/adapters/agents/launch-env'
import { generateClaudeSettings } from '@harness/kernel/adapters/agents/claude-code/settings'
import { generateCodexConfig } from '@harness/kernel/adapters/agents/codex/config'
import { resolveRoleGrants, withModel, type loadRoleContract } from '@harness/kernel/adapters/agents/manifest'
import { grantVariables } from '@harness/kernel/adapters/agents/variables'
import type { LoadedProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import {
  createRoleLauncher,
  type ProcessRunOptions,
  startProcessRun
} from '@harness/kernel/loops/runtimes/engine/run-process'
import { SqliteCheckpointer } from '@harness/kernel/loops/runtimes/engine/sqlite-checkpointer'
import {
  detectUsageLimit,
  parseClaudeModel,
  parseClaudeReportedCacheRead,
  parseClaudeUsageUnits,
  parseCodexModel,
  parseCodexUsageUnits,
  type UsageLimit
} from '../../loops/dev-review/dispatch/dispatch'
import { readClaudeTurnOutput, readCodexTurnOutput } from '../../loops/dev-review/driver/turn-result'

export const READ_ONLY_SESSION_AGENTS = ['claude-code', 'codex'] as const
export type ReadOnlySessionAgent = (typeof READ_ONLY_SESSION_AGENTS)[number]

/** The capability contract of a role, as `loadRoleContract` returns it. */
export type RoleContract = ReturnType<typeof loadRoleContract>

const SESSION_STEP_ID = 'review'

/** What the launched agent's environment carries from the caller's own: the one list every agent launch shares. */
export function readOnlyEnvAllowlist(): string[] {
  return agentEnvAllowlist()
}

type SpawnFn = NonNullable<ProcessRunOptions['spawnFn']>

/** What a caller hands the session: everything one fresh session needs. */
export interface ReadOnlySessionRequest {
  /** The role the one step runs as. */
  role: string
  /** The role's capability contract, as a value. */
  contract: RoleContract
  /** The id of the one-step flow. */
  flowId: string
  /** The question the run is started with. */
  question: string
  prompt: string
  /** The read-only folder: the session's only working directory. */
  stagedDir: string
  /** A scratch folder outside the copy, for what the session's launch generates. */
  scratch: string
  outputSchema: Record<string, unknown>
  agent: ReadOnlySessionAgent
  model?: string
  timeoutMs: number
  /**
   * Keeps the instruction files inside the folder (`AGENTS.md`) from being loaded as instructions. Codex loads
   * them by itself unless told not to; the Claude Code launch loads none in any session.
   */
  withoutProjectInstructions?: boolean
  /** Shown in the flow; defaults to the flow id. */
  displayName?: string
  /** Shown in the flow; defaults to the display name. */
  description?: string
}

/** What a finished session showed at the adapter boundary. */
export interface ReadOnlySessionFacts {
  cancelled: boolean
  /** The session ran to the time limit and was stopped there; a slow vendor, not a cancel. */
  timedOut?: boolean
  /** The session continued an earlier one instead of starting fresh. */
  resumed?: boolean
  terminal: string | null
  errors: readonly string[]
  hasResult: boolean
  /** The structured value read from the stream, before any validation. */
  raw: unknown
  sessionId: string | null
  /** The model the agent says ran; absent when it names none, never the model that was asked for. */
  model?: string
  /** Set when the session ended without an answer because its agent's usage limit was reached. */
  usageLimit?: UsageLimit
  /** How long the session ran. */
  durationMs?: number
  /** The tokens the agent's own output reported; a figure it did not report is absent, never zero. */
  usage?: SessionUsage
}

export interface SessionUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadInputTokens?: number
}

/** The tokens of a session, from the output the agent printed; `undefined` when it reports none. */
function sessionUsage(agent: ReadOnlySessionAgent, stdout: string): SessionUsage | undefined {
  const claude = agent === 'claude-code'
  const { units } = (claude ? parseClaudeUsageUnits : parseCodexUsageUnits)(stdout)
  if (units.input === null || units.output === null) return undefined
  // The cache parsers read an unreported figure as zero, so only a reported one is taken.
  const cacheRead = claude ? parseClaudeReportedCacheRead(stdout) : (units.cache ?? undefined)
  return {
    // Input is every input token. Claude reports its cache read and creation apart; Codex's input already holds them.
    inputTokens: claude ? units.input + (units.cache ?? 0) : units.input,
    outputTokens: units.output,
    ...(cacheRead === undefined ? {} : { cacheReadInputTokens: cacheRead })
  }
}

/** The one-step flow: the agent step alone, no step before or after it, and no `resume`. */
export function readOnlySessionFlow(options: {
  flowId: string
  role: string
  displayName?: string
  description?: string
}): string {
  const displayName = options.displayName ?? options.flowId
  return [
    'schema_version: "2.0"',
    `id: ${options.flowId}`,
    `display_name: ${displayName}`,
    `description: ${options.description ?? displayName}`,
    'experimental: true',
    'benchmarked: false',
    'defaults:',
    '  model: process-supplied',
    'agents:',
    `  - role: ${options.role}`,
    'steps:',
    `  - id: ${SESSION_STEP_ID}`,
    '    type: agent',
    `    role: ${options.role}`,
    '    prompt_template: "{{question}}"',
    `    permission: ${options.role}/grants.yaml`,
    '    working_directory: "."',
    '    max_turns: 200',
    ''
  ].join('\n')
}

function sessionProcess(request: ReadOnlySessionRequest): LoadedProcess {
  const folder = join(request.scratch, 'process')
  mkdirSync(folder, { recursive: true })
  const flowPath = join(folder, 'session.flow.yaml')
  writeFileSync(
    flowPath,
    readOnlySessionFlow({
      flowId: request.flowId,
      role: request.role,
      ...(request.displayName === undefined ? {} : { displayName: request.displayName }),
      ...(request.description === undefined ? {} : { description: request.description })
    })
  )
  return {
    folder,
    identity: { id: request.flowId, version: '1', flow: 'session.flow.yaml', roles: [request.role] },
    flowKey: 'default',
    flowPath,
    flowPaths: { default: flowPath },
    rolePaths: [],
    digest: ''
  }
}

/** A spawn that hands every complete stdout line to `line` as well as to the executor, and its exit code to `exited`. */
function teeStdout(spawnFn: SpawnFn, line: (text: string) => void, exited: (code: number | null) => void): SpawnFn {
  return (command, args, options) => {
    const child = spawnFn(command, args, options)
    let pending = ''
    child.stdout?.on('data', (chunk) => {
      pending += chunk.toString()
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const text of lines) if (text.trim() !== '') line(text)
    })
    child.on('close', (code) => {
      if (pending.trim() !== '') line(pending)
      pending = ''
      exited(code)
    })
    return child
  }
}

/**
 * Starts one fresh session and returns what it showed. `spawnFn` stands in for
 * the process spawn offline.
 */
export async function startReadOnlySession(
  request: ReadOnlySessionRequest,
  spawnFn: SpawnFn = (command, args, options) => spawn(command, args, options)
): Promise<ReadOnlySessionFacts> {
  const generatedDir = join(request.scratch, 'generated')
  const grants = withModel(resolveRoleGrants(request.contract), request.model)
  mkdirSync(generatedDir, { recursive: true })
  const outputSchemaPath = join(generatedDir, 'output.schema.json')
  writeFileSync(outputSchemaPath, JSON.stringify(request.outputSchema))
  const paths = {
    generatedDir,
    outputSchemaPath,
    outputSchema: request.outputSchema,
    variables: grantVariables(request.stagedDir, request.scratch)
  }
  const generated =
    request.agent === 'claude-code' ? generateClaudeSettings(grants, paths) : generateCodexConfig(grants, paths)
  // A top-level key, so it stands before the first table of the file.
  const config = generated.files['config.toml']
  if (request.withoutProjectInstructions === true && request.agent === 'codex') {
    if (config === undefined) throw new Error('the Codex launch has no config.toml to turn project instructions off in')
    generated.files['config.toml'] = `project_doc_max_bytes = 0\n${config}`
  }
  const launcher = createRoleLauncher(generated, {
    generatedDir,
    allowedPermissions: [`${request.role}/grants.yaml`],
    timeoutMs: request.timeoutMs,
    stageCodexLogin: request.agent === 'codex'
  })
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN
  const login: Record<string, string> =
    request.agent === 'claude-code' && token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}
  const roles = { [request.role]: { ...launcher, env: { ...launcher.env, ...login } } }
  const transcript: string[] = []
  let exitCode: number | null = null
  const tee = teeStdout(
    spawnFn,
    (line) => transcript.push(line),
    (code) => {
      exitCode = code
    }
  )
  const checkpointer = new SqliteCheckpointer({
    path: join(request.scratch, 'checkpoints.sqlite'),
    revision: request.flowId,
    model: request.model ?? '',
    agent: request.agent
  })
  const started = Date.now()
  let outcome: Awaited<ReturnType<typeof startProcessRun>>
  try {
    // No continued session: the flow has no `resume` and the run names none to continue.
    outcome = await startProcessRun({
      process: sessionProcess(request),
      question: request.question,
      bindings: { actions: {}, decisions: {}, roles },
      checkpointer,
      workingDirectoryRoot: request.stagedDir,
      spawnFn: tee,
      envAllowlist: readOnlyEnvAllowlist(),
      stepPrompts: { [SESSION_STEP_ID]: () => request.prompt }
    })
  } finally {
    checkpointer.close()
  }
  const durationMs = Date.now() - started
  const stdout = transcript.join('\n')
  const read = request.agent === 'claude-code' ? readClaudeTurnOutput(stdout) : readCodexTurnOutput(stdout)
  const completed = outcome.reason === 'completed'
  // The executor stops the agent at the launcher's time limit; a step that ends there unfinished was cut off.
  const timedOut = !completed && Date.now() - started >= request.timeoutMs
  const hasResult = completed && read.terminalResults > 0
  // The vendor's own output says why a session gave no answer; an answered one met no limit.
  const usageLimit =
    hasResult && read.raw !== null && read.raw !== undefined
      ? null
      : detectUsageLimit(request.agent === 'claude-code' ? 'claude' : 'codex', stdout, exitCode, Date.now())
  const usage = sessionUsage(request.agent, stdout)
  // Codex names its model only in the session record under the home this launch used.
  const model = request.agent === 'claude-code' ? parseClaudeModel(stdout) : parseCodexModel(stdout, generatedDir)
  return {
    ...(usageLimit === null ? {} : { usageLimit }),
    durationMs,
    ...(usage === undefined ? {} : { usage }),
    ...(model === null ? {} : { model }),
    cancelled: outcome.reason === 'paused' && !timedOut,
    timedOut,
    resumed: false,
    terminal: read.terminal,
    errors: [...read.errors, ...(outcome.reason === 'failed' ? [outcome.error] : [])],
    hasResult,
    raw: read.raw,
    sessionId: read.sessionId
  }
}
