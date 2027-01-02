/**
 * The subscription limits of Claude Code and Codex, as one kind of reading.
 *
 * Claude Code writes them on a `rate_limit_event` line of its own stream;
 * Codex gives them when its app server is asked, with no prompt and no turn of
 * a model. Neither is a published format, so whatever does not read as
 * expected gives no reading and one of Vinaya's own reasons. The reader reads
 * and returns: it saves nothing, and nothing it returns carries an identifier
 * or a credit balance.
 */
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { operatorCodexAuthPath } from './codex/auth.js'

/** Every reason the reader can give for having no reading. None holds text from Claude Code or Codex. */
export const LIMIT_REASONS = {
  claudeNotJson: 'The limit line of Claude Code is missing or is not JSON.',
  claudeNotLimitLine: 'The line of Claude Code is not a limit line.',
  claudeNoPercentage: 'The limit line of Claude Code holds no percentage Vinaya can read.',
  claudeUnknownShape: 'The limit line of Claude Code has a shape Vinaya does not know.',
  codexNotStarted: 'The Codex program could not be started.',
  codexEnded: 'The Codex program ended without an answer.',
  codexTimedOut: 'The Codex program did not answer in time.',
  codexError: 'The Codex program answered with an error.',
  codexNoPercentage: 'The answer of Codex holds no percentage Vinaya can read.',
  codexUnknownShape: 'The answer of Codex has a shape Vinaya does not know.'
} as const

export type LimitReason = (typeof LIMIT_REASONS)[keyof typeof LIMIT_REASONS]

/** A field the reader does not know: its name and the type of its value, and the value only for a number or a boolean. */
export interface UnknownField {
  name: string
  type: 'string' | 'number' | 'boolean' | 'null' | 'array' | 'object'
  value?: number | boolean
}

export interface LimitWindow {
  name: string
  /** From 0 to 100. */
  usedPercent: number
  /** Seconds since 1970, or `null` when the source gives none. */
  resetsAt: number | null
  status: string | null
  fields: UnknownField[]
}

/** One part of the week, named only by its label. */
export interface LimitScope {
  label: string
  group: 'claimed' | 'others'
  /** From 0 to 100. */
  usedPercent: number
  resetsAt: number | null
  atLimit: boolean | null
  fields: UnknownField[]
}

export interface LimitReading {
  agent: 'claude-code' | 'codex'
  /** ISO text in UTC. */
  takenAt: string
  /** Who gave `takenAt`: the line of the agent, or Vinaya's clock. */
  takenAtFrom: 'line' | 'vinaya'
  /** The label of the subscription. Only Codex says which one its reading belongs to. */
  subscription: string | null
  windows: LimitWindow[]
  scopes: LimitScope[]
  fields: UnknownField[]
}

export type LimitResult = { ok: true; reading: LimitReading } | { ok: false; reason: LimitReason }

export interface LimitInputs {
  /** A secret of this computer, which the labels are made with. */
  key: string | Uint8Array
  clock?: () => Date
}

const LABEL_LENGTH = 16
const labelOf = (identifier: string, key: LimitInputs['key']): string =>
  createHmac('sha256', key).update(identifier).digest('hex').slice(0, LABEL_LENGTH)

/** What a name or a status word of either source looks like; an identifier, with its hyphens or long digit runs, does not. */
const PLAIN_WORD = /^(?!.*\d{4})[A-Za-z][A-Za-z0-9_]{0,47}$/
/** Names whose number or boolean could be an identifier or a balance, so only the type is kept. */
const PRIVATE_NAME = /id$|uuid|account|session|balance|credit/i

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Every field of `object` the reader has not read itself. A name that is no plain word is replaced by its label. */
function unknownFields(object: Json, known: readonly string[], key: LimitInputs['key']): UnknownField[] {
  return Object.entries(object)
    .filter(([name]) => !known.includes(name))
    .map(([name, value]) => {
      const type = value === null ? 'null' : Array.isArray(value) ? 'array' : (typeof value as UnknownField['type'])
      const keep = (typeof value === 'number' || typeof value === 'boolean') && !PRIVATE_NAME.test(name)
      return { name: PLAIN_WORD.test(name) ? name : labelOf(name, key), type, ...(keep ? { value } : {}) }
    })
}

/** `value` as a percentage from 0 to 100, free of binary fraction noise; `null` when it is no number from 0 to `full`. */
function percent(value: unknown, full: 1 | 100): number | null {
  if (typeof value !== 'number' || !(value >= 0 && value <= full)) return null
  return Math.round(value * (100 / full) * 1e6) / 1e6
}

/** A reset time: absent is `null`, and anything but a positive number is `undefined`, a changed shape. */
function resetTime(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/

const refused = (reason: LimitReason): { ok: false; reason: LimitReason } => ({ ok: false, reason })

/** The reading of one limit line of Claude Code. */
export function readClaudeLimitLine(line: string | null | undefined, inputs: LimitInputs): LimitResult {
  let event: unknown
  try {
    event = JSON.parse(line ?? '')
  } catch {
    return refused(LIMIT_REASONS.claudeNotJson)
  }
  if (!isObject(event) || event.type !== 'rate_limit_event') return refused(LIMIT_REASONS.claudeNotLimitLine)
  const info = event.rate_limit_info
  if (!isObject(info)) return refused(LIMIT_REASONS.claudeUnknownShape)
  const unknownShape = refused(LIMIT_REASONS.claudeUnknownShape)
  const noPercentage = refused(LIMIT_REASONS.claudeNoPercentage)

  const unified = info.unifiedWindows ?? {}
  if (!isObject(unified)) return unknownShape
  const raw = new Map<string, unknown>(Object.entries(unified))
  if (info.fastWeeklyPace !== undefined) raw.set('fastWeeklyPace', info.fastWeeklyPace)

  // The status, and after a threshold the numbers, beside `rateLimitType` belong to the window it names.
  const type = typeof info.rateLimitType === 'string' ? info.rateLimitType : null
  const besideNames = ['status', 'utilization', 'resetsAt', 'surpassedThreshold']
  const beside = Object.fromEntries(Object.entries(info).filter(([name]) => besideNames.includes(name)))
  const named = type === null ? undefined : raw.get(type)
  const merged = type !== null && (isObject(named) || (named === undefined && info.utilization !== undefined))
  if (merged) raw.set(type, { ...beside, ...(isObject(named) ? named : {}) })

  const windows: LimitWindow[] = []
  for (const [name, window] of raw) {
    if (!isObject(window)) return unknownShape
    const usedPercent = percent(window.utilization, 1)
    if (usedPercent === null) return noPercentage
    const resetsAt = resetTime(window.resetsAt)
    if (resetsAt === undefined) return unknownShape
    const status = window.status ?? null
    if (status !== null && !(typeof status === 'string' && PLAIN_WORD.test(status))) return unknownShape
    windows.push({
      name: PLAIN_WORD.test(name) ? name : labelOf(name, inputs.key),
      usedPercent,
      resetsAt,
      status,
      fields: unknownFields(window, ['utilization', 'resetsAt', 'status'], inputs.key)
    })
  }
  if (windows.length === 0) return noPercentage

  const usageScopes = info.usageScopes ?? {}
  if (!isObject(usageScopes)) return unknownShape
  const others = usageScopes.others ?? {}
  if (!isObject(others)) return unknownShape
  // One shape keys a part of the week by its identifier; the other holds it as `usage_scope`.
  const parts: Array<[LimitScope['group'], unknown, unknown]> = Object.entries(others).map(([identifier, part]) => [
    'others',
    identifier,
    part
  ])
  const claimed = usageScopes.claimed
  if (claimed !== undefined && claimed !== null)
    parts.unshift(['claimed', isObject(claimed) ? claimed.usage_scope : undefined, claimed])
  const scopes: LimitScope[] = []
  for (const [group, identifier, part] of parts) {
    if (!isObject(part) || typeof identifier !== 'string' || identifier === '') return unknownShape
    const usedPercent = percent(part.utilization, 1)
    if (usedPercent === null) return noPercentage
    const resetsAt = resetTime(part.resets_at)
    const atLimit = part.at_limit ?? null
    if (resetsAt === undefined || (atLimit !== null && typeof atLimit !== 'boolean')) return unknownShape
    scopes.push({
      label: labelOf(identifier, inputs.key),
      group,
      usedPercent,
      resetsAt,
      atLimit,
      fields: unknownFields(part, ['usage_scope', 'utilization', 'resets_at', 'at_limit'], inputs.key)
    })
  }

  const writtenAt = event.written_at
  if (
    writtenAt !== undefined &&
    !(typeof writtenAt === 'string' && ISO_UTC.test(writtenAt) && Number.isFinite(Date.parse(writtenAt)))
  )
    return unknownShape

  return {
    ok: true,
    reading: {
      agent: 'claude-code',
      takenAt: writtenAt ?? (inputs.clock?.() ?? new Date()).toISOString(),
      takenAtFrom: writtenAt === undefined ? 'vinaya' : 'line',
      subscription: null,
      windows,
      scopes,
      fields: [
        ...unknownFields(event, ['type', 'rate_limit_info', 'written_at', 'session_id', 'uuid'], inputs.key),
        ...unknownFields(
          info,
          ['rateLimitType', 'unifiedWindows', 'fastWeeklyPace', 'usageScopes', ...(merged ? besideNames : [])],
          inputs.key
        ),
        ...unknownFields(usageScopes, ['claimed', 'others'], inputs.key)
      ]
    }
  }
}

/** A window of Codex is named by its length, with Claude Code's names for the two lengths both have. */
const windowName = (minutes: number): string =>
  minutes === 300 ? 'five_hour' : minutes === 10080 ? 'seven_day' : `${minutes}_minutes`

function readCodexAnswer(result: unknown, inputs: LimitInputs): LimitResult {
  const unknownShape = refused(LIMIT_REASONS.codexUnknownShape)
  if (!isObject(result) || !isObject(result.rateLimits)) return unknownShape
  const limits = result.rateLimits
  const windows: LimitWindow[] = []
  for (const window of [limits.primary, limits.secondary]) {
    if (window === undefined || window === null) continue
    if (!isObject(window)) return unknownShape
    const usedPercent = percent(window.usedPercent, 100)
    if (usedPercent === null) return refused(LIMIT_REASONS.codexNoPercentage)
    const minutes = window.windowDurationMins
    const resetsAt = resetTime(window.resetsAt)
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes <= 0 || resetsAt === undefined)
      return unknownShape
    windows.push({
      name: windowName(minutes),
      usedPercent,
      resetsAt,
      status: null,
      fields: unknownFields(window, ['usedPercent', 'windowDurationMins', 'resetsAt'], inputs.key)
    })
  }
  if (windows.length === 0) return refused(LIMIT_REASONS.codexNoPercentage)
  const account = result.accountId
  return {
    ok: true,
    reading: {
      agent: 'codex',
      takenAt: (inputs.clock?.() ?? new Date()).toISOString(),
      takenAtFrom: 'vinaya',
      subscription: typeof account === 'string' && account !== '' ? labelOf(account, inputs.key) : null,
      windows,
      scopes: [],
      fields: [
        ...unknownFields(result, ['rateLimits', 'accountId'], inputs.key),
        ...unknownFields(limits, ['primary', 'secondary', 'limitId'], inputs.key)
      ]
    }
  }
}

/** The running Codex program, as far as the reader uses it. */
export interface CodexProcess {
  stdin: Writable
  stdout: Readable
  /** `error` says it could not be started; `close` that it ended and its output is read. */
  on(event: 'error' | 'close', listener: () => void): unknown
  /** Ends it and whatever it started. */
  kill(): void
}

export type StartCodex = (env: Readonly<Record<string, string | undefined>>) => CodexProcess

/**
 * Starts `command` in a process group of its own, so ending it also ends what
 * it started (an installed `codex` can be a launcher of the real program). Its
 * error stream is never read.
 */
export function startProgram(
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): CodexProcess {
  const child = spawn(command, args, { env: { ...env }, stdio: ['pipe', 'pipe', 'ignore'], detached: true })
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    on: (event, listener) => child.on(event, listener),
    kill: () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
      } catch {
        // The group has already ended.
      }
      child.stdin.destroy()
      child.stdout.destroy()
    }
  }
}

const startCodexAppServer: StartCodex = (env) => startProgram('codex', ['app-server'], env)

/** Under the 20 seconds the question may take, with room left to end the program. */
export const CODEX_TIMEOUT_MS = 19_000

export interface CodexLimitInputs extends LimitInputs {
  start?: StartCodex
  env?: Readonly<Record<string, string | undefined>>
  home?: string
  timeoutMs?: number
}

/**
 * Asks the installed Codex program for the limits of the signed-in
 * subscription: `initialize`, then `account/rateLimits/read`, one JSON object
 * a line. Codex reads its own login; the reader only names the directory it is
 * in, and passes on no API key.
 */
export function readCodexLimits(inputs: CodexLimitInputs): Promise<LimitResult> {
  const source = inputs.env ?? process.env
  const env: Record<string, string | undefined> = {
    ...source,
    CODEX_HOME: dirname(operatorCodexAuthPath(source, inputs.home ?? homedir())),
    OPENAI_API_KEY: undefined,
    CODEX_API_KEY: undefined
  }

  return new Promise((resolve) => {
    let child: CodexProcess
    try {
      child = (inputs.start ?? startCodexAppServer)(env)
    } catch {
      resolve(refused(LIMIT_REASONS.codexNotStarted))
      return
    }
    let settled = false
    let awaited = 1
    let pending = ''
    const finish = (result: LimitResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.kill()
      resolve(result)
    }
    const timer = setTimeout(() => finish(refused(LIMIT_REASONS.codexTimedOut)), inputs.timeoutMs ?? CODEX_TIMEOUT_MS)
    const send = (message: Json) => child.stdin.write(`${JSON.stringify(message)}\n`)
    const take = (line: string) => {
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      if (!isObject(message) || message.id !== awaited || message.method !== undefined) return
      if (message.error !== undefined) finish(refused(LIMIT_REASONS.codexError))
      else if (awaited === 2) finish(readCodexAnswer(message.result, inputs))
      else {
        awaited = 2
        send({ method: 'initialized' })
        send({ id: 2, method: 'account/rateLimits/read' })
      }
    }

    child.on('error', () => finish(refused(LIMIT_REASONS.codexNotStarted)))
    child.on('close', () => finish(refused(LIMIT_REASONS.codexEnded)))
    // A program that ends early breaks the pipe; `close` reports it.
    child.stdin.on('error', () => {})
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      const lines = `${pending}${chunk}`.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) if (!settled) take(line)
    })
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'vinaya', version: '1' } } })
  })
}
