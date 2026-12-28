/**
 * What a person's agent sessions recorded about their work on one branch, read from the records Claude Code and Codex
 * keep on this machine: when it started and ended, the models and the tokens. Only records that name this branch and a
 * folder of this repository are read. A figure no record holds stays absent; nothing is estimated.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import * as zlib from 'node:zlib'

export type CodingAgent = 'claude-code' | 'codex'

/** One coding agent's work on the branch inside the asked window. */
export type SessionWork = {
  agent: CodingAgent
  startMs: number
  endMs: number
  /** Every model of a main conversation, in the order first seen. */
  models: string[]
  /** The model of the newest main-conversation message; absent when no record names one. */
  model?: string
  /**
   * Every input token, the cached ones included; absent with `outputTokens` when no record reports usage, or when one
   * session that worked with a model reports none: a sum without it would be a smaller number, not the total.
   */
  inputTokens?: number
  outputTokens?: number
  cacheReadInputTokens?: number
}

export type DispatchSpan = { fromMs: number; toMs: number }

export type SessionWindow = {
  branch: string
  /** The repository's folders: its main checkout and every worktree of it. */
  roots: readonly string[]
  /** Only records written after this, in ms; absent reads from the first. */
  sinceMs?: number
  untilMs: number
  /** A session that started inside one of these spans is one Vinaya dispatched while shipping, not the person's. */
  dispatched?: readonly DispatchSpan[]
}

type Usage = { input: number; output: number; cacheRead: number }
type Message = { atMs: number; model?: string; main: boolean; usage?: Usage }
type Session = { firstMs: number; times: number[]; messages: Map<string, Message> }

const newSession = (): Session => ({ firstMs: Number.POSITIVE_INFINITY, times: [], messages: new Map() })

const whole = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/** `<synthetic>` marks a message no model wrote; a name that would break its backticks is no model name either. */
const modelName = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[^`<>\r\n]+$/.test(value) ? value : undefined

const timeMs = (value: unknown): number => (typeof value === 'string' ? Date.parse(value) : Number.NaN)

function inside(roots: readonly string[], cwd: unknown): boolean {
  return typeof cwd === 'string' && roots.some((root) => cwd === root || cwd.startsWith(`${root}${sep}`))
}

function json(line: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line) as unknown
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Every file under `directory` whose name matches, changed no earlier than `sinceMs`. An unreadable folder holds none. */
function filesUnder(directory: string, name: RegExp, sinceMs: number): string[] {
  let entries: string[]
  try {
    entries = readdirSync(directory, { recursive: true, encoding: 'utf8' })
  } catch {
    return []
  }
  return entries.flatMap((entry) => {
    if (!name.test(entry)) return []
    const path = join(directory, entry)
    try {
      const stat = statSync(path)
      return stat.isFile() && stat.mtimeMs >= sinceMs ? [path] : []
    } catch {
      return []
    }
  })
}

/** Claude Code: `<projects>/<folder>/<session>.jsonl`, and each helper agent's record under `<session>/subagents/`. */
function claudeSessions(env: NodeJS.ProcessEnv, window: SessionWindow): Session[] {
  const projects = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'projects')
  if (!existsSync(projects)) return []
  const sessions = new Map<string, Session>()
  for (const path of filesUnder(projects, /\.jsonl$/, window.sinceMs ?? 0)) {
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch {
      continue
    }
    // Cheap refusal of the many records of other work, before any line is parsed.
    if (!text.includes(JSON.stringify(window.branch))) continue
    for (const line of text.split('\n')) {
      const entry = json(line)
      if (!entry || entry.gitBranch !== window.branch || !inside(window.roots, entry.cwd)) continue
      if (entry.type !== 'assistant' && entry.type !== 'user') continue
      const atMs = timeMs(entry.timestamp)
      if (!Number.isFinite(atMs)) continue
      const id = typeof entry.sessionId === 'string' ? entry.sessionId : path
      const session = sessions.get(id) ?? newSession()
      sessions.set(id, session)
      session.firstMs = Math.min(session.firstMs, atMs)
      session.times.push(atMs)
      const message = entry.message as
        | { id?: unknown; model?: unknown; usage?: Record<string, unknown> }
        | null
        | undefined
      if (entry.type !== 'assistant' || !message) continue
      const usage = message.usage
      const cacheRead = whole(usage?.cache_read_input_tokens)
      // One message is written on several lines, each with its usage so far: the last one stands.
      session.messages.set(typeof message.id === 'string' ? message.id : `${path}:${session.messages.size}`, {
        atMs,
        model: modelName(message.model),
        main: entry.isSidechain !== true,
        ...(usage
          ? {
              usage: {
                input: whole(usage.input_tokens) + cacheRead + whole(usage.cache_creation_input_tokens),
                output: whole(usage.output_tokens),
                cacheRead
              }
            }
          : {})
      })
    }
  }
  return [...sessions.values()]
}

/** Codex compresses a session's record once it is idle; `null` when this runtime cannot read one. */
function codexText(path: string): string | null {
  try {
    const bytes = readFileSync(path)
    if (!path.endsWith('.zst')) return bytes.toString('utf8')
    const decompress = (zlib as unknown as { zstdDecompressSync?: (input: Buffer) => Buffer }).zstdDecompressSync
    return decompress ? decompress(bytes).toString('utf8') : null
  } catch {
    return null
  }
}

/** Codex: `sessions/<y>/<m>/<d>/rollout-*.jsonl[.zst]`, one for each thread, naming its folder and branch first. */
function codexSessions(env: NodeJS.ProcessEnv, window: SessionWindow): Session[] {
  const directory = join(env.CODEX_HOME || join(env.HOME || homedir(), '.codex'), 'sessions')
  const sessions: Session[] = []
  for (const path of filesUnder(directory, /rollout-.*\.jsonl(\.zst)?$/, window.sinceMs ?? 0)) {
    const lines = codexText(path)?.split('\n')
    if (!lines) continue
    const meta = json(lines[0] ?? '')
    const head = meta?.type === 'session_meta' ? (meta.payload as Record<string, unknown> | undefined) : undefined
    const git = head?.git as { branch?: unknown } | undefined
    if (git?.branch !== window.branch || !inside(window.roots, head?.cwd)) continue
    const session = newSession()
    const main = head?.thread_source !== 'subagent'
    for (const line of lines) {
      const entry = json(line)
      const atMs = timeMs(entry?.timestamp)
      if (!entry || !Number.isFinite(atMs)) continue
      session.firstMs = Math.min(session.firstMs, atMs)
      session.times.push(atMs)
      const payload = entry.payload as {
        response_id?: unknown
        turn_id?: unknown
        model?: unknown
        usage?: Record<string, unknown>
      }
      // Each turn names its model before any usage, and a record with no usage line still names it.
      if (entry.type === 'turn_context' && modelName(payload?.model) !== undefined)
        session.messages.set(`turn:${String(payload.turn_id)}`, { atMs, model: modelName(payload.model), main })
      if (entry.type !== 'token_usage_record') continue
      if (!payload?.usage) continue
      session.messages.set(
        typeof payload.response_id === 'string' ? payload.response_id : `${path}:${session.messages.size}`,
        {
          atMs,
          model: modelName(payload.model),
          main,
          usage: {
            input: whole(payload.usage.input_tokens),
            output: whole(payload.usage.output_tokens),
            cacheRead: whole(payload.usage.cached_input_tokens)
          }
        }
      )
    }
    sessions.push(session)
  }
  return sessions
}

function workOf(agent: CodingAgent, sessions: Session[], window: SessionWindow): SessionWork | null {
  const { dispatched } = window
  const within = (atMs: number): boolean => atMs > (window.sinceMs ?? 0) && atMs <= window.untilMs
  const own = sessions.filter((s) => !dispatched?.some((span) => s.firstMs >= span.fromMs && s.firstMs <= span.toMs))
  const times = own.flatMap((s) => s.times.filter(within))
  if (times.length === 0) return null
  const messages = own.flatMap((s) => [...s.messages.values()].filter((m) => within(m.atMs)))
  const main = messages.filter((m) => m.main && m.model !== undefined).sort((a, b) => a.atMs - b.atMs)
  const used = messages.flatMap((m) => (m.usage ? [m.usage] : []))
  const partial = own.some((s) => {
    const inWindow = [...s.messages.values()].filter((m) => within(m.atMs))
    return inWindow.length > 0 && inWindow.every((m) => m.usage === undefined)
  })
  const sum = (key: keyof Usage): number => used.reduce((total, usage) => total + usage[key], 0)
  const model = main.at(-1)?.model
  return {
    agent,
    startMs: times.reduce((a, b) => Math.min(a, b)),
    endMs: times.reduce((a, b) => Math.max(a, b)),
    models: [...new Set(main.map((m) => m.model as string))],
    ...(model === undefined ? {} : { model }),
    ...(used.length === 0 || partial
      ? {}
      : { inputTokens: sum('input'), outputTokens: sum('output'), cacheReadInputTokens: sum('cacheRead') })
  }
}

/** The work each coding agent's sessions recorded on the branch inside the window, oldest first; empty when none did. */
export function readSessionWork(env: NodeJS.ProcessEnv, window: SessionWindow): SessionWork[] {
  return [
    workOf('claude-code', claudeSessions(env, window), window),
    workOf('codex', codexSessions(env, window), window)
  ]
    .filter((work): work is SessionWork => work !== null)
    .sort((a, b) => a.startMs - b.startMs)
}
