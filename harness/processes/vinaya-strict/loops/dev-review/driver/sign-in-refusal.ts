/**
 * A refused sign-in on the Engine runner (`loop.md`, "A sign-in refusal pauses"): reading it from a launch's own
 * error record, the pause detail that names the sign-in command, and whether the agent is signed in again.
 *
 * Nothing here reads, prints or stores a login. The status command's output is discarded, and of the Keychain
 * entry only the change time is taken: no `-w`, no `-g`, and no line of what `security` printed leaves this module.
 */

import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  CLAUDE_KEYCHAIN_SERVICE,
  resolveOAuthConfigSourceDir
} from '@harness/kernel/adapters/agents/claude-code/auth.js'
import { CODEX_KEYCHAIN_SERVICE, codexKeychainAccount } from '@harness/kernel/adapters/agents/codex/auth.js'
import { type AgentVendor, detectUsageLimit } from '../dispatch/dispatch.js'
import { liveRunEnv } from './live-check.js'

// --- reading the refusal ------------------------------------------------------

/**
 * What Codex's error message holds when its sign-in is refused. Both wordings come from the program's own text at
 * version 0.174.0; neither was seen in a live run.
 */
const CODEX_REFUSALS = ['sign in again', '401 unauthorized']

type StreamRecord = {
  type?: unknown
  error?: unknown
  is_api_error_message?: unknown
  is_error?: unknown
  message?: unknown
}

function recordsOf(stdout: string): StreamRecord[] {
  const records: StreamRecord[] = []
  for (const line of stdout.split('\n')) {
    try {
      const parsed = JSON.parse(line) as unknown
      if (typeof parsed === 'object' && parsed !== null) records.push(parsed as StreamRecord)
    } catch {
      // not a JSON line — keep scanning
    }
  }
  return records
}

/**
 * Did this launch end because the agent's sign-in was refused? Read only from the vendor's own error record, never
 * from the exit code alone and never from text an agent or a tool printed. A usage limit in the same output wins.
 *
 * Claude Code: an `assistant` record whose top-level `error` is `authentication_failed`, no later successful turn,
 * and a failed end (an exit other than 0, or a `result` with `is_error: true`). Codex: a launch that did not exit
 * with 0, after an `error` or `turn.failed` record whose message holds a refusal wording, with no later completed turn.
 */
export function detectSignInRefusal(
  agent: AgentVendor,
  stdout: string,
  exitCode: number | null,
  nowMs: number = Date.now()
): boolean {
  if (detectUsageLimit(agent, stdout, exitCode, nowMs) !== null) return false
  let refused = false
  if (agent === 'codex') {
    if (exitCode === 0) return false
    for (const record of recordsOf(stdout)) {
      if (record.type === 'turn.completed') refused = false
      const message =
        record.type === 'error'
          ? record.message
          : record.type === 'turn.failed'
            ? (record.error as { message?: unknown } | null | undefined)?.message
            : undefined
      if (typeof message === 'string' && CODEX_REFUSALS.some((words) => message.toLowerCase().includes(words)))
        refused = true
    }
    return refused
  }
  if (agent !== 'claude') return false
  let failedResult = false
  for (const record of recordsOf(stdout)) {
    if (record.type === 'assistant') {
      if (record.error === 'authentication_failed') refused = true
      else if (record.error === undefined && record.is_api_error_message !== true) refused = false
    } else if (record.type === 'result') {
      failedResult = record.is_error === true
      if (!failedResult) refused = false
    }
  }
  return refused && (exitCode !== 0 || failedResult)
}

// --- the pause ----------------------------------------------------------------

/** The command that signs each agent in on this machine. */
export const SIGN_IN_COMMANDS: Record<AgentVendor, string> = { claude: 'claude auth login', codex: 'codex login' }

/** The prefix a sign-in pause detail starts with — the one marker the watcher and the comments tell it by. */
const SIGN_IN_PAUSE_PREFIX = 'Signed out:'

/** The pause detail for a refused sign-in: who is signed out, the command that signs it in, and what happens next. */
export function signInPauseDetail(agent: AgentVendor): string {
  return (
    `${SIGN_IN_PAUSE_PREFIX} ${agent} is signed out on this machine. Sign it in with \`${SIGN_IN_COMMANDS[agent]}\`; ` +
    'the run goes on by itself after the sign-in'
  )
}

/** The agent a sign-in pause detail names, or `null` when the detail is no such pause. */
export function signInAgentFromDetail(detail: string | undefined): AgentVendor | null {
  const named = /^Signed out: (claude|codex) is signed out/.exec(detail ?? '')?.[1]
  return (named as AgentVendor | undefined) ?? null
}

// --- signed in again ----------------------------------------------------------

/** How long one status or Keychain command may take; a later answer counts as not signed in. */
export const SIGN_IN_COMMAND_TIMEOUT_MS = 10_000

/** What the check asks of the host, injectable so a test needs no real login. */
export type SignInAgainSources = {
  env: Readonly<Record<string, string | undefined>>
  home: string
  platform: NodeJS.Platform
  /** Runs one command within its time bound; `status` is `null` when it could not run or ran out of time. */
  run: (file: string, args: readonly string[]) => { status: number | null; stdout: string }
  /** The modification time of the file at `path`, or `null` when there is none. */
  modifiedMs: (path: string) => number | null
}

const REAL_SOURCES: SignInAgainSources = {
  env: process.env,
  home: homedir(),
  platform: process.platform,
  run: (file, args) => {
    const done = spawnSync(file, [...args], {
      env: liveRunEnv(process.env),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: SIGN_IN_COMMAND_TIMEOUT_MS
    })
    return { status: done.error ? null : done.status, stdout: done.stdout ?? '' }
  },
  modifiedMs: (path) => {
    try {
      return statSync(path).mtimeMs
    } catch {
      return null
    }
  }
}

const STATUS_COMMANDS: Record<AgentVendor, readonly [string, ...string[]]> = {
  claude: ['claude', 'auth', 'status'],
  codex: ['codex', 'login', 'status']
}

/** The change time of one Keychain entry, from the `mdat` line `security` prints without the secret. */
function keychainModifiedMs(sources: SignInAgainSources, service: string, account: string): number | null {
  if (sources.platform !== 'darwin') return null
  const found = sources.run('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account])
  if (found.status !== 0) return null
  const at = /"mdat"<timedate>=[^\n]*?"(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z/.exec(found.stdout)
  if (!at) return null
  const [year, month, day, hour, minute, second] = at.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number
  ]
  return Date.UTC(year, month - 1, day, hour, minute, second)
}

/** When the agent's stored login last changed: the newest of its login file and its Keychain entry, or `null`. */
function loginChangedMs(agent: AgentVendor, sources: SignInAgainSources): number | null {
  let file: string
  let entry: number | null
  if (agent === 'claude') {
    file = join(resolveOAuthConfigSourceDir(sources.env, sources.home), '.credentials.json')
    // Two entries can share the service name, so only the account's own one is asked for.
    const account = sources.env.USER ?? sources.env.LOGNAME
    entry = account ? keychainModifiedMs(sources, CLAUDE_KEYCHAIN_SERVICE, account) : null
  } else {
    const codexHome = sources.env.CODEX_HOME ?? join(sources.home, '.codex')
    file = join(codexHome, 'auth.json')
    entry = keychainModifiedMs(sources, CODEX_KEYCHAIN_SERVICE, codexKeychainAccount(codexHome))
  }
  const times = [sources.modifiedMs(file), entry].filter((time): time is number => time !== null)
  return times.length === 0 ? null : Math.max(...times)
}

/**
 * True only when the stored login changed after the pause and the agent's own status command reports a sign-in.
 * The answer alone is not enough: Codex reports a sign-in from a stored login the provider refuses. Any failure
 * reads as not signed in yet.
 */
export function signedInAgain(
  agent: AgentVendor,
  pausedAt: string,
  sources: SignInAgainSources = REAL_SOURCES
): boolean {
  try {
    const changed = loginChangedMs(agent, sources)
    if (changed === null || !(changed > Date.parse(pausedAt))) return false
    const [file, ...args] = STATUS_COMMANDS[agent]
    return sources.run(file, args).status === 0
  } catch {
    return false
  }
}
