/**
 * The subscription limits of the agents of a task run, saved on the computer that runs it.
 *
 * Claude Code writes its limits in its own output, so each limit line an agent writes is one reading. Codex is asked,
 * by this process, when an agent starts and when it ends. Nothing here is ever waited on: a reading that cannot be
 * made or saved is saved as not known where saving works, said once in the run's log, and changes nothing else.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import {
  type CodexProcess,
  type LimitReading,
  type LimitReason,
  type LimitResult,
  readClaudeLimitLine,
  readCodexLimits,
  type StartCodex,
  startProgram
} from '@harness/kernel/adapters/agents/subscription-limits'
import { configProvider } from '@harness/kernel/config/loader/config-provider'
import type { SpawnFn } from '@attalabs/vinaya-engine'

/** The folder of the readings, directly in the repository's runtime folder. */
export const LIMIT_READINGS_DIRNAME = 'limit-readings'
const KEY_FILENAME = 'limit-readings.key'

/** The reasons of this module, beside the reader's own. A reason is all that is ever said about a failed reading. */
export const RUN_LIMIT_REASONS = {
  stopped: 'The run ended while the question was open.',
  notMade: 'The reading could not be made.',
  noKey: 'The key of this computer for the labels could not be made or read.',
  notSaved: 'The reading could not be saved.'
} as const

export type SavedReason = LimitReason | (typeof RUN_LIMIT_REASONS)[keyof typeof RUN_LIMIT_REASONS]

export interface LimitReadingsOptions {
  /** Where this computer's key for the labels is, or is made. */
  keyPath: string
  clock?: () => Date
  /** Reads one limit line of Claude Code. */
  readClaudeLine?: typeof readClaudeLimitLine
  /** Present for a run on Codex, whose limits are asked; without it they are read from the agents' output. */
  codex?: { start: StartCodex; ask: typeof readCodexLimits }
}

/** What the live runner gives a run on `agent`. */
export function liveLimitReadings(
  agent: 'claude' | 'codex',
  homeDir: string = configProvider().homeDir
): LimitReadingsOptions {
  const keyPath = join(homeDir, KEY_FILENAME)
  if (agent !== 'codex') return { keyPath }
  return {
    keyPath,
    codex: { start: (env) => startProgram('codex', ['app-server'], env), ask: readCodexLimits }
  }
}

const KEY_TEXT = /^[0-9a-f]{64}$/

function readKey(path: string): string {
  const key = readFileSync(path, 'utf8')
  if (!KEY_TEXT.test(key)) throw new Error('not a key')
  chmodSync(path, 0o600)
  return key
}

/**
 * This computer's key, made once. A new key is written whole beside its place and then linked there, which fails when
 * another run linked its own first, so every run reads the same one.
 */
export function computerKey(path: string): string {
  try {
    return readKey(path)
  } catch {
    // Not made yet.
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const staged = `${path}.${randomUUID()}.tmp`
  writeFileSync(staged, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
  try {
    linkSync(staged, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  } finally {
    rmSync(staged, { force: true })
  }
  return readKey(path)
}

/** Which agent of the run a reading belongs to. */
export interface LimitLaunch {
  seat: string
  round: number
}

type Moment = 'line' | 'start' | 'end'

/** One line of a run's file. */
export type SavedLimitReading = LimitLaunch & {
  task: number
  run: string
  /** `line` for a limit line of the output; `start` or `end` for an answer asked for at that moment of the agent. */
  moment: Moment
  savedAt: string
} & ({ known: true; reading: LimitReading } | { known: false; reason: SavedReason })

export interface LimitReadings {
  /** Wraps the start of an agent. `launchOf` names the agent a launch starts; a launch it does not name is not read. */
  watch: (
    spawnFn: SpawnFn,
    launchOf: (
      args: readonly string[],
      env: Readonly<Record<string, string | undefined>> | undefined
    ) => LimitLaunch | undefined
  ) => SpawnFn
  /** Ends the run's readings without waiting: an open question is stopped and saved as not known. */
  close: () => void
}

/** No limit line is near this long, so a longer line is dropped as it arrives. */
const LONGEST_LINE = 1024 * 1024
const LIMIT_MARK = 'rate_limit_event'
const LIMIT_LINE_START = '{"type":"rate_limit_event"'

const parsed = (line: string): { type?: unknown } | undefined => {
  try {
    return (JSON.parse(line) ?? {}) as { type?: unknown }
  } catch {
    return undefined
  }
}

interface Asked {
  launch: LimitLaunch
  moment: Moment
}

export function createLimitReadings(input: {
  options: LimitReadingsOptions
  runtimeDir: string
  task: number
  run: string
  /** Appends a line to the run's log. */
  log: (line: string) => void
}): LimitReadings {
  const { options, task, run } = input
  const folder = join(input.runtimeDir, LIMIT_READINGS_DIRNAME)
  const file = join(folder, `${task}-${run.replace(/[^A-Za-z0-9._~-]/g, '-')}.jsonl`)
  const now = (): Date => {
    try {
      return options.clock?.() ?? new Date()
    } catch {
      return new Date()
    }
  }

  const said = new Set<SavedReason>()
  const say = (reason: SavedReason): void => {
    if (said.has(reason)) return
    said.add(reason)
    try {
      input.log(`a limit reading failed: ${reason}`)
    } catch {
      // A log that cannot be written ends nothing.
    }
  }

  const save = ({ launch, moment }: Asked, result: LimitResult | { ok: false; reason: SavedReason }): void => {
    if (!result.ok) say(result.reason)
    try {
      const saved: SavedLimitReading = {
        task,
        run,
        round: launch.round,
        seat: launch.seat,
        moment,
        savedAt: now().toISOString(),
        ...(result.ok ? { known: true, reading: result.reading } : { known: false, reason: result.reason })
      }
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      chmodSync(folder, 0o700)
      // One whole line in one append, so two agents of a run never write into each other's line.
      appendFileSync(file, `${JSON.stringify(saved)}\n`, { mode: 0o600 })
      chmodSync(file, 0o600)
    } catch {
      say(RUN_LIMIT_REASONS.notSaved)
    }
  }

  let closed = false

  // --- Codex: one open question at a time, shared by whoever asks while it is open ---

  interface Question {
    waiting: Asked[]
    child?: CodexProcess
  }
  let open: Question | null = null
  const ask = (codex: NonNullable<LimitReadingsOptions['codex']>, asked: Asked): void => {
    if (closed) {
      save(asked, { ok: false, reason: RUN_LIMIT_REASONS.stopped })
      return
    }
    if (open !== null) {
      open.waiting.push(asked)
      return
    }
    const question: Question = { waiting: [asked] }
    open = question
    const answer = (result: LimitResult | { ok: false; reason: SavedReason }): void => {
      if (open !== question) return
      open = null
      for (const each of question.waiting) save(each, result)
    }
    // Asked after the caller has gone on, so neither the start nor the end of an agent waits for it.
    void Promise.resolve()
      .then(async () => {
        if (open !== question) return
        let key: string
        try {
          key = computerKey(options.keyPath)
        } catch {
          return answer({ ok: false, reason: RUN_LIMIT_REASONS.noKey })
        }
        answer(
          await codex.ask({
            key,
            clock: now,
            start: (env) => {
              question.child = codex.start(env)
              return question.child
            }
          })
        )
      })
      .catch(() => answer({ ok: false, reason: RUN_LIMIT_REASONS.notMade }))
  }

  // --- Claude Code: each limit line of an agent's output ---

  const takeLine = (launch: LimitLaunch, line: string): void => {
    if (!line.includes(LIMIT_MARK)) return
    const event = parsed(line)
    // A line that only mentions limit lines, as a file an agent read may, is none; one cut short is a failed reading.
    if (event === undefined ? !line.trimStart().startsWith(LIMIT_LINE_START) : event.type !== LIMIT_MARK) return
    const asked: Asked = { launch, moment: 'line' }
    let key: string
    try {
      key = computerKey(options.keyPath)
    } catch {
      save(asked, { ok: false, reason: RUN_LIMIT_REASONS.noKey })
      return
    }
    try {
      save(asked, (options.readClaudeLine ?? readClaudeLimitLine)(line, { key, clock: now }))
    } catch {
      save(asked, { ok: false, reason: RUN_LIMIT_REASONS.notMade })
    }
  }

  /** What is still to be done for each agent when the run ends. */
  const unfinished = new Set<() => void>()

  const readOutput = (child: ReturnType<SpawnFn>, launch: LimitLaunch): void => {
    const decoder = new StringDecoder('utf8')
    // The line still arriving: nothing else of the output is kept.
    let carry = ''
    let dropping = false
    let ended = false
    const takeRest = (): void => {
      const rest = carry
      carry = ''
      takeLine(launch, rest)
    }
    unfinished.add(takeRest)
    child.stdout?.on('data', (chunk: Buffer | string) => {
      try {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
        let from = 0
        for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', from)) {
          if (!dropping) takeLine(launch, carry + text.slice(from, end))
          carry = ''
          dropping = false
          from = end + 1
        }
        if (!dropping) carry += text.slice(from)
        if (carry.length > LONGEST_LINE) {
          carry = ''
          dropping = true
        }
        // The last line can arrive after the agent ended, with no line break behind it.
        if (ended && parsed(carry) !== undefined) takeRest()
      } catch {
        say(RUN_LIMIT_REASONS.notMade)
      }
    })
    child.on('close', () => {
      try {
        ended = true
        // A line still cut short may be finished by what arrives next; the run's end takes it as it is.
        if (parsed(carry) !== undefined) takeRest()
      } catch {
        say(RUN_LIMIT_REASONS.notMade)
      }
    })
  }

  const askAround = (
    child: ReturnType<SpawnFn>,
    codex: NonNullable<LimitReadingsOptions['codex']>,
    launch: LimitLaunch
  ): void => {
    ask(codex, { launch, moment: 'start' })
    let ended = false
    const end = (): void => {
      if (ended) return
      ended = true
      unfinished.delete(end)
      ask(codex, { launch, moment: 'end' })
    }
    unfinished.add(end)
    child.on('close', () => {
      try {
        end()
      } catch {
        say(RUN_LIMIT_REASONS.notMade)
      }
    })
  }

  return {
    watch: (spawnFn, launchOf) => (command, args, spawnOptions) => {
      const child = spawnFn(command, args, spawnOptions)
      try {
        const launch = launchOf(args, spawnOptions?.env)
        if (launch === undefined) return child
        if (options.codex) askAround(child, options.codex, launch)
        else readOutput(child, launch)
      } catch {
        say(RUN_LIMIT_REASONS.notMade)
      }
      return child
    },
    close: () => {
      try {
        closed = true
        for (const finish of [...unfinished]) finish()
        unfinished.clear()
        const question = open
        if (question === null) return
        open = null
        for (const each of question.waiting) save(each, { ok: false, reason: RUN_LIMIT_REASONS.stopped })
        question.child?.kill()
      } catch {
        say(RUN_LIMIT_REASONS.notMade)
      }
    }
  }
}
